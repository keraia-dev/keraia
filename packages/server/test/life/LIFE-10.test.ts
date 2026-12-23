// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { chmodSync, linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { WATCH_MS } from "../../src/life/index.ts";
import { createLog } from "../../src/life/log.ts";
import { newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { type LogEntry, ManualClock, testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { modules } from "./modules.ts";

function newLog(fileBytes?: number) {
  const folder = mkdtempSync(join(tmpdir(), "krs-log-"));
  after(() => rmSync(folder, { recursive: true, force: true }));
  const clock = new ManualClock();
  const elsewhere: LogEntry[] = [];
  let lost = 0;
  const log = createLog({ clock, onLost: () => { lost++; }, fallback: { write: (level, code, facts = {}) => { elsewhere.push({ level, code, facts }); } }, ...(fileBytes !== undefined && { fileBytes }) });
  const lines = () => readdirSync(folder).sort().reverse().flatMap((name) => readFileSync(join(folder, name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>));
  return { folder, clock, elsewhere, log, lines, lost: () => lost };
}

describe("LIFE-10 diagnostic log", () => {
  test("LIFE-10 equal entries become a count, and no other entry is lost between them", () => {
    const { clock, folder, lines, log } = newLog();
    log.open(folder);
    for (let count = 0; count < 100_000; count++) log.write("error", "registry_failed", { name: "crossref", status: count % 2 === 0 ? 500 : 503 });
    assert.equal(lines().length, 2);
    clock.advance(60_000);
    log.write("error", "registry_failed", { name: "crossref", status: 500 });
    log.close();
    const seen = new Map<unknown, number>();
    for (const { status, repeated = 1 } of lines()) seen.set(status, (seen.get(status) ?? 0) + (repeated as number));
    assert.deepEqual([...seen], [[500, 50_001], [503, 50_000]]);
  });

  // Mutation: what was counted is forgotten when there are too many different entries to remember.
  test("LIFE-10 a count is written before its entry is forgotten", () => {
    const { folder, lines, log } = newLog();
    log.open(folder);
    for (let count = 0; count < 7; count++) log.write("error", "registry_failed", { name: "crossref" });
    for (let count = 0; count < 1_000; count++) log.write("warn", "request_failed", { request: count });
    assert.deepEqual(lines().filter(({ code }) => code === "registry_failed").map(({ repeated }) => repeated), [undefined, 6]);
    assert.equal(lines().filter(({ code }) => code === "request_failed").length, 1_000);
  });

  test("LIFE-10 different entries fill three files at most, the newest last", () => {
    const { folder, lines, log } = newLog(1_000);
    log.open(folder);
    for (let count = 0; count < 500; count++) log.write("warn", "request_failed", { request: count });
    const files = readdirSync(folder).sort();
    assert.deepEqual(files, ["server.log", "server.log.1", "server.log.2"]);
    for (const file of files) assert.ok(statSync(join(folder, file)).size <= 1_000);
    const numbers = lines().map(({ request }) => request as number);
    assert.deepEqual(numbers, Array.from({ length: numbers.length }, (_, index) => 500 - numbers.length + index));
  });

  test("LIFE-10 before the lock is taken, and when the folder cannot be used, entries go to standard error", () => {
    const { elsewhere, folder, log } = newLog();
    const outside = mkdtempSync(join(tmpdir(), "krs-log-"));
    after(() => rmSync(outside, { recursive: true, force: true }));
    log.write("info", "early");
    symlinkSync(outside, join(folder, "link"));
    log.open(join(folder, "link"));
    log.write("info", "late");
    assert.deepEqual(elsewhere.map(({ code }) => code), ["early", "log_failed", "late"]);
    assert.deepEqual(readdirSync(outside), []);
  });

  // Mutations: the log is opened through a link; a second name is not looked for.
  test("LIFE-10 a log that is a link or has a second name is left alone", () => {
    for (const plant of [symlinkSync, linkSync]) {
      const { elsewhere, folder, log } = newLog();
      const other = join(folder, "somebody's file");
      writeFileSync(other, "untouched");
      plant(other, join(folder, "server.log"));
      log.open(folder);
      log.write("info", "late");
      assert.deepEqual([elsewhere.map(({ code }) => code), readFileSync(other, "utf8")], [["log_failed", "late"], "untouched"], plant.name);
    }
  });

  test("LIFE-10 a server whose log cannot be written starts and records commands", async () => {
    const root = newProject();
    writeFileSync(join(root, ".keraia/log"), "in the way");
    const server = await startProcess(root);
    (await server.client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok();
    assert.match(server.log(), /"code":"log_failed"/);
    assert.deepEqual((await server.client.call("getHealth")).ok().status.warnings.map(({ code }) => code), ["log_unwritable"]);
  });

  test("LIFE-10 a log that fails later is lost once, and what comes then goes to standard error", () => {
    const { elsewhere, folder, log, lost } = newLog(200);
    log.open(folder);
    log.write("info", "early");
    // The next entries need a second file, and nobody can make one here any more.
    chmodSync(folder, 0o500);
    for (let count = 0; count < 20; count++) log.write("info", "late", { count });
    chmodSync(folder, 0o700);
    assert.equal(lost(), 1);
    assert.deepEqual([elsewhere.filter(({ code }) => code === "log_failed").length, elsewhere.at(-1)!.facts], [1, { count: 19 }]);
  });

  test("LIFE-10 not even a standard error that nobody reads any more ends the server then", async () => {
    const root = newProject();
    writeFileSync(join(root, ".keraia/log"), "in the way");
    // A pipe without a reader, as after the end of the program that has started the server.
    const orphaned = (command: string[]) => ["/bin/sh", "-c", 'mkfifo "$0" && exec 3<>"$0" 2>"$0" 3>&- && rm "$0" && exec "$@"', join(root, "pipe"), ...command];
    const server = await startProcess(root, undefined, orphaned);
    (await server.client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok();
    server.signal("SIGTERM");
    assert.deepEqual(await server.exited, { code: 0, signal: null });
  });

  test("LIFE-10 the log is private and holds places and codes, never the text of an error, a setting or a request", async () => {
    const canary = "canary-51c9";
    const root = newProject();
    const config = join(root, "keraia.toml");
    writeFileSync(config, readFileSync(config, "utf8").replace(/^display_name = .*$/m, `display_name = "${canary}"`));
    assert.ok(readFileSync(config, "utf8").includes(canary));
    const seams = testSeams();
    const log = createLog({ clock: seams.clock, fallback: seams.log });
    const folder = join(root, ".keraia/log");
    log.open(folder);
    const broken = (): never => { throw new Error(canary); };
    const { client, life, stop } = await startTestServer({
      root, seams: { ...seams, log: Object.assign(log, { entries: seams.log.entries }) },
      parts: { modules: { ...modules, build: ({ jobs, life }) => { life.onWatch(broken); jobs.start({ kind: "build", equal: canary, run: async () => broken() }); return {}; } } },
    });
    seams.steps.fail("command.validated", new Error(canary));
    (await client.call("changeGlossary", { body: { add: [canary] } })).refused("internal");
    seams.clock.advance(WATCH_MS);
    await seams.clock.turn();
    life.onLeaving("jobs", broken);
    await stop();
    log.close();
    const text = readFileSync(join(folder, "server.log"), "utf8");
    for (const code of ["job_failed", "request_failed", "watch_failed", "stop_hook_failed"]) assert.ok(text.includes(`"code":"${code}"`), code);
    assert.ok(!text.includes(canary));
    assert.deepEqual([folder, join(folder, "server.log")].map((path) => statSync(path).mode & 0o777), [0o700, 0o600]);
  });
});
