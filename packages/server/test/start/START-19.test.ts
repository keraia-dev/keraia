// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { initProject } from "@keraia/kernel/project";
import { LIMITS } from "../../src/limits.ts";
import { type Received, cursorOf } from "../../src/ports/index.ts";
import { createStart, noteLedger } from "../../src/start/index.ts";
import { registerFolder } from "../../src/start/register.ts";
import { LedgerTail } from "../../src/start/tail.ts";
import { startProcess } from "../support/process.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { WATCH_MS } from "../../src/life/index.ts";
import { PATIENT, begin, canonical, clientOf, eventsFile, eventsIn, headFile, launch, listing, lockFile, refusal, rewriteLedger, scratch, stop, usedProject } from "./support.ts";

const add = async (server: Awaited<ReturnType<typeof begin>>, term: string) => { (await clientOf(server).call("changeGlossary", { body: { add: [term] } })).ok(); };
const lastOf = (root: string) => cursorOf(eventsIn(root).at(-1)!);
const typesAfter = (root: string, seq: number) => eventsIn(root).slice(seq + 1).map(({ type }) => type);

async function assertAsked(root: string, origin: string, machine?: { register: string }): Promise<void> {
  const before = listing(root);
  const { code, details } = await refusal(root, machine && { machine });
  assert.deepEqual([code, details], ["ledger_not_accepted", { origin, last: lastOf(root) }]);
  assert.deepEqual(listing(root), before);
}
/** What the other modules are told about the origin, now. */
const receivedIn = (root: string, register?: string): Received | undefined =>
  createStart({ sync: { sync() {}, durability: "device" }, limits: LIMITS, ...(register !== undefined && { machine: { register } }) }).inspect(root).received;

async function accept(root: string, machine?: { register: string }): Promise<Awaited<ReturnType<typeof begin>>> {
  return begin(root, { consent: { acceptLedger: lastOf(root) }, ...(machine && { machine }) });
}
const backupOf = (root: string) => { const backup = join(scratch(), "backup"); cpSync(join(root, ".keraia/ledger"), backup, { recursive: true }); return backup; };
const restore = (root: string, backup: string) => { rmSync(join(root, ".keraia/ledger"), { recursive: true }); cpSync(backup, join(root, ".keraia/ledger"), { recursive: true }); };

describe("START-19 the ledger came with the folder, or was restored", () => {
  test("START-19 (a) made elsewhere: asked once, and everything up to there counts as received", async () => {
    const root = await usedProject(2);
    const there = { register: join(scratch(), "b") };
    await assertAsked(root, "elsewhere", there);
    const until = lastOf(root);
    const server = await accept(root, there);
    await add(server, "mine");
    await server.stop();
    assert.deepEqual(receivedIn(root, there.register), { origin: "elsewhere", until });
    // On the machine where it was made it is longer than when it was closed there, so somebody else has added to it.
    await assertAsked(root, "rewritten");
    assert.equal(receivedIn(await usedProject()), undefined);
  });

  test("START-19 (b) longer than remembered after a crash: starts, and nothing is received", PATIENT, async () => {
    const root = canonical(newProject());
    const server = await startProcess(root);
    for (const term of ["a", "b"]) (await server.client.call("changeGlossary", { body: { add: [term] } })).ok();
    server.signal("SIGKILL");
    await server.exited;
    assert.ok((await launch(root)).ok);
    await stop(root);
    assert.equal(receivedIn(root), undefined);
  });

  /** The bytes of the failed command are in the file, so it is longer than the server knows. */
  const failNext = ({ seams }: Awaited<ReturnType<typeof begin>>) => { seams.steps.at("sync.before", () => { seams.sync.failNext(); }); };
  for (const [when, run] of [
    ["and the server looks around once more", async (server) => {
      failNext(server);
      (await clientOf(server).call("changeGlossary", { body: { add: ["doubtful"] } })).refused("outcome_unknown");
      server.seams.clock.advance(WATCH_MS);
      for (let turns = 0; turns < 3; turns++) await server.seams.clock.turn();
    }],
    ["while the server is stopping", async (server) => {
      const hold = server.seams.steps.hold("command.validated");
      const late = clientOf(server).call("changeGlossary", { body: { add: ["doubtful"] } });
      await hold.reached;
      failNext(server);
      const over = server.stop();
      hold.release();
      (await late).refused("outcome_unknown");
      await over;
    }],
  ] as [string, (server: Awaited<ReturnType<typeof begin>>) => Promise<void>][]) {
    test(`START-19 (b) a write fails ${when}: the next start asks nobody, because the ledger is still ours`, async () => {
      const root = canonical(newProject());
      const server = await begin(root);
      await add(server, "recorded");
      await run(server);
      await server.stop();
      await (await begin(root)).stop();
      assert.equal(receivedIn(root), undefined);
      assert.equal(typesAfter(root, 0).filter((type) => type === "glossary.updated").length, 2);
    });
  }

  test("START-19 (b) what no sync has brought to the drive is not remembered: a power cut may take it, also after the next start has read it", async () => {
    const root = canonical(newProject());
    const server = await begin(root);
    await add(server, "recorded");
    const { size } = statSync(eventsFile(root));
    failNext(server);
    (await clientOf(server).call("changeGlossary", { body: { add: ["doubtful"] } })).refused("outcome_unknown");
    await server.stop();
    const seams = testSeams("interrupted");
    seams.steps.fail("start.load");
    await assert.rejects(begin(root, { seams }));
    truncateSync(eventsFile(root), size);
    await (await begin(root)).stop();
    assert.equal(receivedIn(root), undefined);
  });

  test("START-19 longer than remembered after a stop in good order: somebody has added to it", async () => {
    const root = await usedProject();
    const copy = join(scratch(), "p");
    cpSync(root, copy, { recursive: true });
    knowLedger(copy);
    const other = await begin(copy);
    await add(other, "a decision by somebody else");
    await other.stop();
    for (const file of [eventsFile, headFile]) cpSync(file(copy), file(root));
    await assertAsked(root, "rewritten");
    const until = lastOf(root);
    await (await accept(root)).stop();
    assert.deepEqual(receivedIn(root), { origin: "rewritten", until });
  });

  test("START-19 (c) a backup was restored: asked once, its events are still ours, and it goes on", async () => {
    const root = await usedProject(1);
    const backup = backupOf(root);
    const later = await begin(root);
    for (const term of ["lost 1", "lost 2"]) await add(later, term);
    await later.stop();
    restore(root, backup);
    await assertAsked(root, "restored");
    const at = eventsIn(root).length - 1;
    const server = await accept(root);
    await add(server, "after the restore");
    await server.stop();
    assert.deepEqual(typesAfter(root, at), ["glossary.updated"]);
    assert.equal(receivedIn(root), undefined);
    const next = await begin(root);
    await next.stop();
  });

  test("START-19 (d) rewritten while the server was stopped, with a chain that is right: asked, and everything counts as received", async () => {
    const root = await usedProject(2);
    let changed = 0;
    rewriteLedger(root, (event) => (event["type"] === "glossary.updated" && changed++ === 0 ? { ...event, data: { added: ["not what the person said"], removed: [] } } : event));
    assert.equal(changed, 2);
    await assertAsked(root, "rewritten");
    const until = lastOf(root);
    await (await accept(root)).stop();
    assert.deepEqual(receivedIn(root), { origin: "rewritten", until });
    assert.ok(readFileSync(eventsFile(root), "utf8").includes("not what the person said"));
  });

  test("START-19 a shorter ledger with another past is not a restored backup", async () => {
    const root = await usedProject(1);
    const backup = backupOf(root);
    const later = await begin(root);
    for (const term of ["x", "y"]) await add(later, term);
    await later.stop();
    restore(root, backup);
    rewriteLedger(root, (event) => (event["type"] === "glossary.updated" ? { ...event, data: { added: ["forged"], removed: [] } } : event));
    await assertAsked(root, "rewritten");
  });

  test("START-19 what came from elsewhere still counts as received after a backup was restored", async () => {
    const root = await usedProject(2);
    const there = { register: join(scratch(), "b") };
    const until = lastOf(root);
    const first = await accept(root, there);
    await add(first, "mine");
    await first.stop();
    const backup = backupOf(root);
    const second = await begin(root, { machine: there });
    await add(second, "mine as well");
    await second.stop();
    restore(root, backup);
    await assertAsked(root, "restored", there);
    await (await accept(root, there)).stop();
    assert.deepEqual(receivedIn(root, there.register), { origin: "elsewhere", until });
  });

  test("START-19 a record that others could have written is worth nothing", async () => {
    const root = await usedProject(1);
    const machine = { register: join(scratch(), "b") };
    await (await accept(root, machine)).stop();
    await (await begin(root, { machine })).stop();
    chmodSync(machine.register, 0o770);
    await assertAsked(root, "elsewhere", machine);
  });

  test("START-19 the end is noted while the lock is still ours, so nobody writes over what a successor notes", async () => {
    const root = canonical(newProject());
    const seams = testSeams();
    const { sync } = seams.sync;
    const locked: boolean[] = [];
    let isStopping = false;
    Object.assign(seams.sync, { sync() { if (isStopping) locked.push(existsSync(lockFile(root))); sync(); } });
    const server = await begin(root, { seams });
    await add(server, "x");
    isStopping = true;
    await server.stop();
    assert.deepEqual([locked.length > 0, locked.includes(false)], [true, false]);
  });

  test("START-19 the answer holds only for the ledger that was shown", async () => {
    const root = await usedProject(1);
    const machine = { register: join(scratch(), "b") };
    const shown = lastOf(root);
    const other = await begin(root);
    await add(other, "in between");
    await other.stop();
    const { code, details } = await refusal(root, { machine, consent: { acceptLedger: shown } });
    assert.deepEqual([code, details["last"] === shown], ["ledger_not_accepted", false]);
    assert.equal(receivedIn(root), undefined);
  });

  test("START-19 whatever interrupts the acceptance, afterwards it is accepted or asked again, and never anything else", async () => {
    const root = await usedProject(2);
    const outcomes = new Set<string>();
    for (let broken = 0; broken < 8; broken++) {
      const machine = { register: join(scratch(), "b") };
      let syncs = 0;
      const interrupted = createStart({ limits: LIMITS, machine, consent: { acceptLedger: lastOf(root) }, sync: { durability: "device", sync() { if (syncs++ === broken) throw new Error("the machine stopped"); } } });
      try { interrupted.inspect(root); } catch { /* The machine stopped. */ }
      const server = await begin(root, { machine }).then(async (started) => { await started.stop(); return "accepted"; }, (error: { code: string }) => error.code);
      outcomes.add(server);
      assert.ok(readdirSync(machine.register, { withFileTypes: true }).filter(({ name }) => name.endsWith(".json")).length <= 1);
    }
    assert.deepEqual([...outcomes].toSorted(), ["accepted", "ledger_not_accepted"]);
  });

  test("START-19 a ledger that is damaged is not offered for acceptance", async () => {
    const root = await usedProject(2);
    const bytes = readFileSync(eventsFile(root));
    bytes[200]! ^= 1;
    writeFileSync(eventsFile(root), bytes);
    const { code, details } = await refusal(root, { machine: { register: join(scratch(), "b") } });
    assert.deepEqual([code, details], ["ledger_corrupt", { line: 0 }]);
  });

  test("START-19 a project that was moved is still ours; a copy next to it is asked about", async () => {
    const root = await usedProject(1);
    const [moved, copy] = [join(scratch(), "p"), join(scratch(), "p")];
    cpSync(root, copy, { recursive: true });
    await assertAsked(copy, "elsewhere");
    renameSync(root, moved);
    await (await begin(moved)).stop();
    assert.equal(receivedIn(moved), undefined);
  });

  test("START-19 a project that was moved is still ours when another one lies at its old place by now, and also when both change places", async () => {
    const root = await usedProject(1);
    const moved = join(scratch(), "p");
    renameSync(root, moved);
    mkdirSync(root);
    initProject(root, { name: "another one" });
    noteLedger(root, { sync() {} });
    await (await begin(root)).stop();
    await (await begin(moved)).stop();
    const between = join(scratch(), "p");
    renameSync(root, between);
    renameSync(moved, root);
    renameSync(between, moved);
    for (const place of [root, moved]) {
      await (await begin(place)).stop();
      assert.equal(receivedIn(place), undefined);
    }
    // A copy is still a copy, whatever is known about the old place.
    const copy = join(scratch(), "p");
    cpSync(root, copy, { recursive: true });
    await assertAsked(copy, "elsewhere");
  });

  test("START-19 a running server adds to the ledger and notes its end while another start looks at both: nothing is wrong with the ledger", async (t) => {
    const root = canonical(newProject());
    const server = await begin(root);
    const { read } = LedgerTail;
    t.after(() => { LedgerTail.read = read; });
    const { inspect } = createStart({ sync: { sync() {}, durability: "device" }, limits: LIMITS });
    let isLate = false;
    // The other start is held up after it has read the end of the ledger, and before it does anything with it.
    LedgerTail.read = (path, look) => read(path, (tail) => {
      if (!isLate) {
        isLate = true;
        server.records.writer.commit((tx) => tx.append({ type: "glossary.updated", actor: { kind: "kernel", version: "0" }, data: { added: ["meanwhile"], removed: [] } }));
        server.seams.clock.advance(WATCH_MS);
      }
      return look(tail);
    });
    assert.equal(inspect(root).root, root);
    assert.ok(isLate);
  });

  test("START-19 a project whose name changes only in letter case is still ours", async (t) => {
    const root = await usedProject(1);
    const renamed = join(dirname(root), basename(root).toUpperCase());
    if (!existsSync(renamed)) return t.skip("this volume knows letter case");
    renameSync(root, renamed);
    after(() => rmSync(renamed, { recursive: true, force: true }));
    await (await begin(renamed)).stop();
    assert.equal(receivedIn(renamed), undefined);
  });

  test("START-19 what is remembered lies outside of the project, is private, and has no names and no text of it", async () => {
    const root = await usedProject(2);
    const folder = registerFolder();
    const files = listing(folder);
    assert.ok(files.length > 0 && files.every((entry) => / 600 /.test(entry)), files.join("\n"));
    const all = readdirSync(folder).map((name) => readFileSync(join(folder, name), "utf8")).join("\n");
    assert.ok(all.includes(root) && !all.includes("Term 1") && !all.includes('"test"'));
  });

  test("START-19 the offer of the launcher accepts exactly this ledger", PATIENT, async () => {
    const root = await usedProject(2);
    const backup = backupOf(root);
    const later = await begin(root);
    await add(later, "lost");
    await later.stop();
    restore(root, backup);
    const asked = await launch(root);
    assert.ok(!asked.ok);
    assert.deepEqual(asked.error.offer?.run, ["keraia", "serve", "--detach", "--accept-ledger", lastOf(root)]);
    assert.ok((await launch(root, ...asked.error.offer!.run.slice(3))).ok);
    assert.ok((await launch(root, "--restart")).ok);
  });
});
