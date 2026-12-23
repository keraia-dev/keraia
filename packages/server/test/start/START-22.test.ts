// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { Ledger, LedgerError, lockOf, systemRuntime } from "@keraia/kernel/core";
import { WATCH_MS } from "../../src/life/index.ts";
import { hostOf } from "../../src/start/host.ts";
import { isConflictedCopy, isSynced } from "../../src/start/volume.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { type SyncControl, testSeams } from "../support/seams.ts";
import { ON_MAC, PATIENT, begin, canonical, clientOf, eventsFile, eventsIn, launch, listing, lockFile, onVolume, refusal, scratch, usedProject } from "./support.ts";

const ledgerDir = (root: string) => join(root, ".keraia/ledger");
const warningsOf = async (server: Awaited<ReturnType<typeof begin>>) => (await clientOf(server).call("getHealth")).ok().status.warnings.map(({ code }) => code);

describe("START-22 read-only volume or missing permissions", () => {
  test("START-22 a volume attached read-only: the start says so in one line, and reading works without a lock", ON_MAC, async () => {
    const root = await usedProject(2);
    await onVolume("APFS", { readonly: true, fill: (mount) => cpSync(root, join(mount, "p"), { recursive: true }) }, async (mount) => {
      const project = join(mount, "p");
      knowLedger(project);
      const line = await launch(project);
      assert.deepEqual(!line.ok && [line.error.code, line.error.details, line.error.offer], ["project_read_only", { path: project }, undefined]);
      assert.equal(Ledger.read(ledgerDir(project)).length, eventsIn(root).length);
      assert.deepEqual(lockOf(ledgerDir(project)), { state: "free" });
    });
  });

  for (const path of [".keraia", ".keraia/ledger", ".keraia/ledger/events.jsonl", ".keraia/blobs"]) {
    test(`START-22 ${path} cannot be written: refused with its path before anything changes`, async () => {
      const root = await usedProject();
      const mode = path.endsWith(".jsonl") ? 0o400 : 0o500;
      chmodSync(join(root, path), mode);
      const before = listing(root);
      try {
        const { code, details } = await refusal(root);
        assert.deepEqual([code, details], ["project_read_only", { path: join(root, path) }]);
        assert.deepEqual(listing(root), before);
        assert.equal(Ledger.read(ledgerDir(root)).length, eventsIn(root).length);
      } finally {
        chmodSync(join(root, path), 0o700);
      }
    });
  }

  test("START-22 .keraia/run cannot be written: that is said, not that the volume holds no locks", async () => {
    const root = await usedProject();
    chmodSync(join(root, ".keraia/run"), 0o500);
    const before = listing(root);
    const { code, details } = await refusal(root);
    assert.deepEqual([code, details], ["project_read_only", { path: join(root, ".keraia/run/.probe") }]);
    assert.deepEqual(listing(root), before);
  });

  for (const cause of ["EROFS", "EIO"]) test(`START-22 a file that turns out to be closed later in the start has the same name, not a bare ${cause}`, async () => {
    const root = canonical(newProject());
    const seams = testSeams();
    seams.steps.fail("start.recover", Object.assign(new Error("denied"), { code: cause, path: "/p/x" }));
    const { code, details } = await refusal(root, { seams });
    assert.deepEqual([code, details], ["project_read_only", { path: "/p/x" }]);
  });
});

describe("START-23 network share or synced folder", () => {
  test("START-23 a network volume is refused before anything is written", async () => {
    const root = canonical(newProject());
    const before = listing(root);
    const { code, details } = await refusal(root, { machine: { volumeOf: () => ({ shared: true, owners: true }) } });
    assert.deepEqual([code, details], ["unsupported_volume", { path: root }]);
    assert.deepEqual(listing(root), before);
  });

  test("START-23 a volume that cannot sync a folder is refused", async () => {
    const root = canonical(newProject());
    const probe = join(root, ".keraia/run/.probe");
    const sync = { durability: "device", sync() { if (existsSync(probe)) throw Object.assign(new Error("not here"), { code: "EINVAL" }); } } as unknown as SyncControl;
    const { code, details } = await refusal(root, { seams: { ...testSeams(), sync } });
    assert.deepEqual([code, details], ["unsupported_volume", { path: join(root, ".keraia/run") }]);
    assert.deepEqual([existsSync(probe), existsSync(lockFile(root))], [false, false]);
  });

  for (const [what, isLiving] of [["a number that nobody has here", false], ["the number of a living process", true]] as const) {
    test(`START-23 the lock of another computer with ${what} is never taken over`, async () => {
      const root = canonical(newProject());
      const pid = isLiving ? process.ppid : 99_999_999;
      const owner = { pid, startedAt: "2026-12-01T10:00:00.000Z", host: "other", program: "keraia serve", hostId: "sha256:other", boot: "", start: "", file: "1:1", token: "t" };
      writeFileSync(lockFile(root), JSON.stringify(owner));
      const before = listing(root);
      const { code, details, message } = await refusal(root);
      assert.deepEqual([code, details], ["locked_by_other_host", { pid, host: "other", startedAt: owner.startedAt, command: "keraia serve" }]);
      assert.match(message, /rm \.keraia\/ledger\/ledger\.lock/);
      assert.deepEqual(listing(root), before);
    });
  }

  test("START-23 a conflicted copy of the ledger is reported while the server runs, and until it is gone", async () => {
    const root = canonical(newProject());
    const server = await begin(root);
    assert.deepEqual((await warningsOf(server)).filter((code) => code === "synced_folder"), []);
    const copy = join(ledgerDir(root), "events (conflicted copy).jsonl");
    const watch = async () => { server.seams.clock.advance(WATCH_MS); for (let turns = 0; turns < 3; turns++) await server.seams.clock.turn(); };
    writeFileSync(copy, "");
    await watch();
    assert.ok((await warningsOf(server)).includes("synced_folder"));
    rmSync(copy);
    await watch();
    assert.ok(!(await warningsOf(server)).includes("synced_folder"));
  });

  test("START-23 folders of the usual services and their names for a second version are known", () => {
    const home = "/Users/a";
    for (const folder of ["Library/Mobile Documents/com~apple~CloudDocs/p", "Library/CloudStorage/OneDrive-Personal/p", "Dropbox/p", "Dropbox (Work)/p", "OneDrive - Uni/p", "Google Drive/p"]) assert.ok(isSynced(`${home}/${folder}`), folder);
    for (const folder of ["p", "Dropbox", "my-dropbox/p", "Documents/OneDriveNotes/p"]) assert.equal(isSynced(`${home}/${folder}`), folder === "Dropbox", folder);
    for (const name of ["events (conflicted copy).jsonl", "events 2.jsonl", "events-laptop.jsonl", "head (conflicted copy)"]) assert.ok(isConflictedCopy(name), name);
    for (const name of ["events.jsonl", "head", "ledger.lock", "checkpoint.json"]) assert.ok(!isConflictedCopy(name), name);
  });
});

describe("START-24 the project is copied, or ledger tools run, during an append", () => {
  // cp and ditto complain about the socket and end with 1, and still copy everything else.
  const run = (program: string, ...args: string[]) => { spawnSync(program, args, { stdio: "ignore" }); };
  const COPY: Record<string, (from: string, to: string) => void> = {
    cp: (from, to) => run("cp", "-R", from, to),
    // Only macOS has it.
    ...(process.platform === "darwin" && { ditto: (from: string, to: string) => run("ditto", from, to) }),
    tar: (from, to) => run("/bin/sh", "-c", 'mkdir "$1" && tar -C "$0" -cf - . | tar -C "$1" -xf -', from, to),
    rsync: (from, to) => run("rsync", "-a", `${from}/`, `${to}/`),
  };

  test("START-24 half a command is written: the tools take it for work in progress, and every copy opens or says that it is torn", PATIENT, async () => {
    const root = canonical(newProject());
    const seams = testSeams();
    const server = await begin(root, { seams });
    const client = clientOf(server);
    (await client.call("changeGlossary", { body: { add: ["confirmed"] } })).ok();
    const known = eventsIn(root).length;
    const copies = new Map<string, string>();
    seams.steps.at("append.partial", () => {
      const bytes = readFileSync(eventsFile(root));
      assert.notEqual(bytes.at(-1), 0x0a, "the command is half written");
      assert.equal(Ledger.read(ledgerDir(root)).length, known);
      assert.throws(() => Ledger.recover(ledgerDir(root)), (error) => error instanceof LedgerError && error.code === "locked");
      for (const [name, copy] of Object.entries(COPY)) {
        const to = join(scratch(), "p");
        copy(root, to);
        assert.ok(existsSync(eventsFile(to)), name);
        copies.set(name, to);
      }
      assert.ok(readFileSync(eventsFile(root)).equals(bytes));
    });
    (await client.call("changeGlossary", { body: { add: ["in progress"] } })).ok();
    assert.equal(copies.size, Object.keys(COPY).length);
    assert.equal(eventsIn(root).length, known + 1);
    for (const [name, copy] of copies) {
      knowLedger(copy);
      assert.equal((await refusal(copy)).code, "ledger_torn", name);
      Ledger.recover(ledgerDir(copy), { runtime: { ...systemRuntime, host: hostOf("keraia-kernel") } }).close();
      knowLedger(copy);
      const second = await begin(copy);
      (await clientOf(second).call("changeGlossary", { body: { add: [name] } })).ok();
    }
    // The copies have gone their own way, and the original never noticed.
    (await client.call("changeGlossary", { body: { add: ["afterwards"] } })).ok();
    assert.deepEqual(eventsIn(root).filter(({ type }) => type === "glossary.updated").length, 3);
  });

  test("START-24 a copy whose head is newer than its events says that events are missing", async () => {
    const root = canonical(newProject());
    const server = await begin(root);
    const copy = join(scratch(), "p");
    cpSync(root, copy, { recursive: true, filter: (path) => !path.endsWith(".sock") });
    (await clientOf(server).call("changeGlossary", { body: { add: ["x"] } })).ok();
    // rsync takes `head` last.
    cpSync(join(ledgerDir(root), "head"), join(ledgerDir(copy), "head"));
    knowLedger(copy);
    const last = eventsIn(root).at(-1)!.seq;
    const { code, details } = await refusal(copy);
    assert.deepEqual([code, details], ["ledger_truncated", { expected: last, found: last - 1 }]);
  });
});

describe("START-25 leftovers of a crash", () => {
  test("START-25 files without a name and folders of jobs go, blobs that nobody names and everything behind a link stay", async () => {
    const root = await usedProject();
    const target = scratch();
    writeFileSync(join(target, "marker"), "untouched");
    const hash = "ab".repeat(32);
    const shard = join(root, ".keraia/blobs/sha256/ab");
    mkdirSync(shard, { recursive: true });
    writeFileSync(join(shard, hash), "nobody names it");
    const leftovers = [join(shard, ".tmp-1"), join(ledgerDir(root), ".tmp-2"), join(root, ".keraia/.tmp-3"), join(root, ".keraia/run/.tmp-4"),
      // A socket whose server was killed before it had a name.
      join(root, ".keraia/run/.0123456789")];
    const [notes, unfinished] = [join(root, "work/notes"), ".keraia-74d64a3d-505a-42e6-9082-abad4e16c7d1"];
    mkdirSync(notes, { recursive: true });
    // The kernel writes a file in work/ under such a name first.
    leftovers.push(join(root, "work", unfinished), join(notes, unfinished));
    const mine = [join(notes, ".keraia-notes"), join(notes, `${unfinished}.txt`), join(target, unfinished)];
    symlinkSync(target, join(notes, "link"));
    for (const path of [...leftovers, ...mine]) writeFileSync(path, "half");
    const job = join(root, ".keraia/tmp/jobs/01J");
    mkdirSync(join(job, "deep"), { recursive: true });
    symlinkSync(target, join(job, "deep/link"));
    symlinkSync(target, join(root, ".keraia/tmp/jobs/link"));
    const kept = join(root, "work/.tmp-of-the-agent");
    writeFileSync(kept, "mine");
    const server = await begin(root);
    assert.deepEqual(leftovers.filter((path) => existsSync(path)), []);
    assert.deepEqual(mine.filter((path) => !existsSync(path)), [], "names that only look like it, and what lies behind a link");
    assert.deepEqual(readdirSync(join(root, ".keraia/tmp/jobs")), []);
    assert.deepEqual([listing(target).length, existsSync(kept), existsSync(join(shard, hash))], [2, true, true]);
    (await clientOf(server).call("getBlob", { params: { sha256: `sha256:${hash}` } })).refused("not_found");
  });

  test("START-25 what cannot be removed is reported, and the server starts", async () => {
    const root = await usedProject();
    const stuck = join(root, ".keraia/tmp/jobs/stuck");
    mkdirSync(stuck);
    writeFileSync(join(stuck, "file"), "x");
    chmodSync(stuck, 0o500);
    try {
      const { seams } = await begin(root);
      assert.ok(seams.log.entries.some(({ code }) => code === "leftover_stays"));
    } finally {
      chmodSync(stuck, 0o700);
    }
  });

  test("START-25 nothing is removed before the lock is held", async () => {
    const root = canonical(newProject());
    await begin(root);
    const file = join(root, ".keraia/tmp/jobs/running");
    writeFileSync(file, "x");
    assert.equal((await refusal(root)).code, "locked");
    assert.ok(existsSync(file));
  });
});
