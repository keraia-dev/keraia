// SPDX-License-Identifier: AGPL-3.0-only

// The watcher of a client, with small programs in the place of the clients. That the real ones obey is in client-laws.ts.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type Workspace, makeWorkspace, runLines, startClient } from "../../src/cli/process.ts";

const mac = { timeout: 60_000, skip: process.platform === "darwin" ? false : "clients can be confined only on macOS" };
const root = realpathSync(mkdtempSync(join(tmpdir(), "keraia-watcher-")));
after(() => rmSync(root, { recursive: true, force: true }));

const isAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(done: () => boolean, ms = 5_000): Promise<boolean> {
  for (let waited = 0; waited < ms && !done(); waited += 20) await new Promise((resolve) => { setTimeout(resolve, 20); });
  return done();
}
const took = async (work: () => Promise<unknown>) => { const from = performance.now(); await work(); return performance.now() - from; };
/** Runs lines of a shell as a client would run. It says the number of a helper it has started. */
const start = (space: Workspace, script: string, how?: { endsItselfMs: number }) => startClient({ program: "/bin/sh", args: ["-c", script], env: { PATH: "/usr/bin:/bin" }, cwd: space.work, confinement: {}, reach: { write: [space.root], ports: [] } }, space, how);
const firstLine = (child: ChildProcess): Promise<string> => new Promise((resolve) => { child.stdout!.once("data", (text: Buffer) => resolve(String(text).trim())); });
const STUBBORN = "trap '' TERM; /bin/sleep 100 & echo $!; while :; do /bin/sleep 1; done";

test("a client that is asked to end gets 5 s, and then it is made to, with everything it has started", mac, async () => {
  const space = makeWorkspace();
  const { child, stop } = start(space, STUBBORN);
  const helper = Number(await firstLine(child));
  const ms = await took(() => Promise.all([stop(), stop()]));
  assert.ok(ms > 4_500 && ms < 9_000, `${ms} ms`);
  assert.deepEqual([isAlive(child.pid!), isAlive(helper)], [false, false]);
  assert.ok(existsSync(space.root), "what it has recorded can still be read");
  space.dispose();
  assert.ok(!existsSync(space.root));
});

test("one that ends when it is asked does not keep anybody waiting", mac, async () => {
  const space = makeWorkspace();
  const { child, stop } = start(space, "echo here; exec /bin/sleep 100");
  await firstLine(child);
  const ms = await took(stop);
  assert.ok(ms < 1_500, `${ms} ms`);
  assert.equal(child.signalCode, "SIGTERM");
  space.dispose();
});

test("one that ends by itself when nothing more comes is left to do so, for as long as it is given", mac, async () => {
  const finishes = "echo here; while read -r _; do :; done; /bin/sleep 0.7; echo saved > saved";
  for (const [how, saved] of [[{ endsItselfMs: 3_000 }, true], [undefined, false]] as const) {
    const space = makeWorkspace();
    const { child, stop } = start(space, finishes, how);
    await firstLine(child);
    const ms = await took(stop);
    assert.deepEqual([existsSync(join(space.work, "saved")), ms < 2_500], [saved, true], `${ms} ms`);
    space.dispose();
  }
});

test("a client that has ended by itself says how, and what it has started goes as well", mac, async () => {
  const space = makeWorkspace();
  const { child, stop } = start(space, "/bin/sleep 100 & echo $!; exit 3");
  const ended = new Promise((resolve) => { child.once("exit", (code) => resolve(code)); });
  const helper = Number(await firstLine(child));
  assert.equal(await ended, 3);
  await stop();
  assert.ok(await until(() => !isAlive(helper)));
  space.dispose();
});

test("only the client is asked to end, and what it has started goes after it, never a program of the system that may wait at a dialog", mac, async () => {
  const space = makeWorkspace();
  // Nobody runs the real one here: this is a program of the same name that only waits.
  symlinkSync("/bin/sleep", join(space.work, "security"));
  const { child, stop } = start(space, `trap 'echo asked >> told; exit 0' TERM
/bin/sh -c 'trap "[ ! -e told ] || echo after >> helped; echo asked >> helped; exit 0" TERM; while :; do /bin/sleep 0.1 & wait; done' & echo $!
"$PWD/security" 100 & echo $!
while :; do /bin/sleep 0.1; done`);
  let said = "";
  child.stdout!.on("data", (text: Buffer) => { said += String(text); });
  assert.ok(await until(() => said.split("\n").length === 3));
  const [helper, waits] = said.split("\n").map(Number) as [number, number];
  try {
    await stop();
    assert.ok(await until(() => !isAlive(helper)));
    assert.equal(readFileSync(join(space.work, "told"), "utf8"), "asked\n");
    assert.equal(readFileSync(join(space.work, "helped"), "utf8"), "after\nasked\n", "it was asked only after the client had ended");
    assert.ok(isAlive(waits), "it is left to end by itself");
  } finally {
    process.kill(waits, "SIGKILL");
    space.dispose();
  }
});

test("no client goes on without its watcher", mac, async () => {
  const space = makeWorkspace();
  const { child, stop } = start(space, STUBBORN);
  const helper = Number(await firstLine(child));
  const watcher = await watcherOf(space);
  process.kill(watcher, "SIGKILL");
  // Another one takes over at once, and it gives the client its 5 s as well.
  assert.ok(await until(() => !isAlive(child.pid!) && !isAlive(helper), 10_000));
  await stop();
  space.dispose();
});

/** The one process that is not of the client and knows its folder. */
async function watcherOf(space: Workspace): Promise<number> {
  const list = spawn("/bin/ps", ["-axo", "pid=,command="], { stdio: ["ignore", "pipe", "ignore"] });
  let text = "";
  for await (const part of list.stdout) text += String(part);
  const found = text.split("\n").filter((line) => line.includes("keraia-watcher") && line.includes(space.root));
  assert.equal(found.length, 1, text);
  return Number(found[0]!.trim().split(" ")[0]);
}

const HOST = `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeWorkspace, startClient, runLines } from ${JSON.stringify(join(import.meta.dirname, "../../src/cli/process.ts"))};
const [how, note] = process.argv.slice(2);
const command = (space) => ({ program: "/bin/sh", args: ["-c", ${JSON.stringify(STUBBORN)}], env: { PATH: "/usr/bin:/bin" }, cwd: space.work, confinement: {}, reach: { write: [space.root], ports: [] } });
const found = [];
const heard = (space, pid, helper) => { found.push([space.root, pid, Number(helper)]); if (found.length === 2) writeFileSync(note, JSON.stringify(found)); };
const one = makeWorkspace();
const { child } = startClient(command(one), one);
child.stdout.once("data", (text) => heard(one, child.pid, text));
// The other way to start one: a client that answers once.
const two = makeWorkspace();
void (async () => { for await (const line of runLines({ ...command(two), input: () => {}, read: "stdout" }, new AbortController().signal)) heard(two, Number(line), line); })();
// It ends in good order when the test has seen that everything runs.
if (how === "ends") process.stdin.once("data", () => process.exit(0));
setInterval(() => {}, 1000);
`;

for (const how of ["is killed", "ends"]) test(`AGENT-06 when the program that started a client ${how}, the client, what it has started and its folder are gone within 10 s`, mac, async () => {
  const [script, note] = [join(root, `host-${how.replace(" ", "-")}.ts`), join(root, `note-${how.replace(" ", "-")}`)];
  writeFileSync(script, HOST);
  const host = spawn(process.execPath, [script, how, note], { stdio: ["pipe", "ignore", "inherit"] });
  const over = new Promise((resolve) => { host.once("exit", resolve); });
  assert.ok(await until(() => existsSync(note) && readFileSync(note, "utf8").endsWith("]]"), 20_000));
  const found = JSON.parse(readFileSync(note, "utf8")) as [folder: string, client: number, helper: number][];
  assert.ok(found.every(([folder, client, helper]) => existsSync(folder) && isAlive(client) && isAlive(helper)));
  if (how === "is killed") host.kill("SIGKILL");
  else host.stdin.write("end\n");
  await over;
  const gone = () => found.every(([folder, client, helper]) => !existsSync(folder) && !isAlive(client) && !isAlive(helper));
  assert.ok(await until(gone, 10_000), JSON.stringify(found.map(([folder, client, helper]) => [existsSync(folder), isAlive(client), isAlive(helper)])));
});

test("the lines of a client are split at line feeds only, and one that never stops talking is stopped", mac, async () => {
  const lines = async (script: string) => {
    const space = makeWorkspace();
    const found: string[] = [];
    try {
      for await (const line of runLines({ program: "/bin/sh", args: ["-c", script], env: { PATH: "/usr/bin:/bin" }, cwd: space.work, confinement: {}, reach: { write: [space.root], ports: [] }, input: (stdin) => stdin.end("asked\n"), read: "stdout" }, new AbortController().signal)) if (found.length < 5) found.push(line);
      return found;
    } finally {
      space.dispose();
    }
  };
  assert.deepEqual(await lines(`read -r heard; printf 'one\\342\\200\\250still one\\n'; echo "$heard"; printf last`), ["one\u2028still one", "asked", "last"]);
  await assert.rejects(lines("exec /usr/bin/yes"), /far more than an answer can hold/);
});

test("a cancelled client is stopped at once for whoever waits, also while a helper holds on to its output", mac, async () => {
  const space = makeWorkspace();
  const controller = new AbortController();
  let helper = 0;
  const ms = await took(async () => {
    for await (const line of runLines({ program: "/bin/sh", args: ["-c", "/bin/sleep 100 & echo $!; wait"], env: { PATH: "/usr/bin:/bin" }, cwd: space.work, confinement: {}, reach: { write: [space.root], ports: [] }, input: () => {}, read: "stdout" }, controller.signal)) {
      helper = Number(line);
      controller.abort();
    }
  }).catch(() => 0);
  assert.ok(ms < 3_000 && helper > 0 && await until(() => !isAlive(helper)));
  space.dispose();
});
