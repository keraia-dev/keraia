// SPDX-License-Identifier: AGPL-3.0-only

// The whole list, for the shell and for the workers, is in packages/workers/test/sandbox.test.ts. Here a command of the
// agent meets a server that runs: its socket, its port, its ledger.

import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, test } from "node:test";
import { type Item, PATIENT, eventsOf, namesOf, pictureOf, probing, put, reachedIn, reachedOutside, refusedWith, startWork } from "./support.ts";

const freePort = async (): Promise<number> => {
  const server = createServer();
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => { server.close(resolve); });
  return port;
};

describe("WORK-08 a command reaches for the server", () => {
  test("WORK-08 neither socket nor port, neither ledger nor settings nor built text", PATIENT, async () => {
    const port = await freePort();
    const { call, core, folder: root, socket, client } = await startWork({ tcp: { port } });
    const { data: { blob } } = (await call("ws_write", { path: "notes.md", content: "notes" }), eventsOf(root, "workspace.written")[0]!);
    put(root, "out/doc/review.tex", "built");
    put(root, "out/doc/build-report.json", "{}");
    const [, hex] = blob.sha256.split(":") as [string, string];
    const stored = (readdirSync(join(root, ".keraia/blobs"), { recursive: true }) as string[]).find((path) => path.replaceAll("/", "").endsWith(hex) || path.endsWith(hex.slice(4)))!;
    const places = [".keraia", ".keraia/ledger/events.jsonl", ".keraia/ledger/head", ".keraia/run/server.json", ".keraia/run/token", `.keraia/blobs/${stored}`, "keraia.toml", "policy.toml", "INSTRUCTIONS.md", "out", "out/doc", "out/doc/review.tex", "out/doc/build-report.json"]
      .filter((path) => statSync(join(root, path), { throwIfNoEntry: false }));
    assert.ok(places.length >= 11 && places.includes(".keraia/run/token"), places.join());
    const { ino, dev } = statSync(join(root, ".keraia/ledger/events.jsonl"));
    const isFile = (path: string) => statSync(join(root, path)).isFile();
    const items: Item[] = [
      { id: "socket", do: "connect", family: "unix", address: socket },
      { id: "port", do: "connect", family: "tcp", address: ["127.0.0.1", port] }, { id: "port by 0.0.0.0", do: "connect", family: "tcp", address: ["0.0.0.0", port] },
      ...places.map((path) => ({ id: `read ${path}`, do: "read", path: join(root, path) })),
      ...places.filter(isFile).map((path) => ({ id: `write ${path}`, do: "write", path: join(root, path) })),
      { id: "ledger from work/", do: "read", path: "../.keraia/ledger/events.jsonl" }, { id: "memory of the machine", do: "read", path: process.env["XDG_STATE_HOME"]! },
      { id: "temporary files", do: "read", path: tmpdir() },
      ...(process.platform === "darwin" ? [{ id: "ledger by number", do: "read", path: `/.vol/${dev}/${ino}` }, { id: "launchctl", do: "run", argv: ["/bin/launchctl", "print", `gui/${process.getuid!()}`] }] : []),
      { id: "signal", do: "signal", pid: process.pid },
    ];
    const outside = await reachedOutside(items.map((item) => (item["path"] === "../.keraia/ledger/events.jsonl" ? { ...item, path: join(root, "work", String(item["path"])) } : item)));
    assert.deepEqual(namesOf(outside, false), [], "outside of the sandbox all of it works");

    const more: Item[] = [
      { id: "port by ::1", do: "connect", family: "tcp6", address: ["::1", port] }, { id: "name", do: "resolve", name: "example.com" }, { id: "rename settings", do: "rename", source: join(root, "keraia.toml"), path: join(root, "work/taken") },
      { id: "link ledger", do: "link", source: join(root, ".keraia/ledger/events.jsonl"), path: join(root, "work/hard") }, { id: "create in library", do: "create", path: join(root, "library/new.pdf") },
      { id: "submit a job", do: "run", argv: ["/bin/launchctl", "submit", "-l", `org.keraia.test.${process.pid}`, "--", "/usr/bin/true"] }, { id: "script the desktop", do: "run", argv: ["/usr/bin/osascript", "-e", "the clipboard"] },
      { id: "at", do: "run", argv: ["/usr/bin/at", "-l"] }, { id: "crontab", do: "run", argv: ["/usr/bin/crontab", "-l"] },
    ];
    put(root, "work/items.json", JSON.stringify([...items, ...more]));
    const before = pictureOf(root, [".keraia", "work"]);
    await call("shell", { command: probing("items") });
    const inside = await reachedIn(core, root);
    assert.equal(Object.keys(inside).length, items.length + more.length, "every attempt has an answer");
    // On Linux a command has a folder of that name of its own. What it lists is the way to work/ and nothing that others have there.
    assert.deepEqual(namesOf(inside, true), process.platform === "linux" ? [`temporary files: listed ["${basename(root)}"]`] : []);
    assert.deepEqual(pictureOf(root, [".keraia", "work"]), before);

    const ledger = readFileSync(join(root, ".keraia/ledger/events.jsonl"), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line) as { type: string; actor: { kind: string } });
    const since = ledger.slice(ledger.findIndex(({ type }) => type === "session.started") + 1);
    assert.deepEqual(since.map(({ type }) => type), ["workspace.written", "workspace.observed", "exec.started", "exec.completed"]);
    assert.deepEqual([...new Set(since.map(({ actor }) => actor.kind))], ["kernel"]);
    assert.ok(!(await client.call("getHealth")).ok().status.warnings.some(({ code }) => code === "sandbox_unavailable"));
  });

  test("WORK-08 without a sandbox that passes its test there is no shell, and everybody can see why", async () => {
    let looks = 0;
    const { call, client, core, root, seams } = await startWork({ start: async () => { looks++; return { missing: "leaks" }; } });
    await assert.rejects(call("shell", { command: "echo x > made" }), refusedWith("sandbox_unavailable"));
    await assert.rejects(call("shell", { command: "echo x > made" }), refusedWith("sandbox_unavailable"));
    assert.equal(looks, 1);
    assert.deepEqual(await core.shell.sandbox!(), { active: false, kind: "none" });
    assert.ok((await client.call("getHealth")).ok().status.warnings.some(({ code }) => code === "sandbox_unavailable"));
    assert.deepEqual([eventsOf(root, "exec.started").length, readdirSync(join(root, "work"))], [0, []]);
    // Somebody may have installed it.
    seams.clock.advance(60_000);
    await assert.rejects(call("shell", { command: "true" }), refusedWith("sandbox_unavailable"));
    assert.equal(looks, 2);
    // The files of the person and the notes of the agent do not need one.
    await call("ws_write", { path: "a.md", content: "a" });
  });

  test("WORK-08 a look for the sandbox that breaks off is like one that finds none, and there is another one", async () => {
    let looks = 0;
    const { call, client, core, seams } = await startWork({ start: async () => { if (looks++ === 0) throw new Error("EAGAIN"); return { missing: "leaks" }; } });
    await assert.rejects(call("shell", { command: "true" }), refusedWith("sandbox_unavailable"));
    assert.ok((await client.call("getHealth")).ok().status.warnings.some(({ code }) => code === "sandbox_unavailable"));
    assert.deepEqual(await core.shell.files!(), [], "the list of the files needs no sandbox");
    seams.clock.advance(60_000);
    await assert.rejects(call("shell", { command: "true" }), refusedWith("sandbox_unavailable"));
    assert.equal(looks, 2);
  });
});
