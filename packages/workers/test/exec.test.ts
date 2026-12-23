// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, statSync, statfsSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { newUlid, sha256, systemRuntime } from "@keraia/kernel/core";
import { type FinishedRun, Shell, type ShellCommand, ShellError, type ShellLimits, scanFolder } from "../src/index.ts";
import { PATIENT, tempDir, tempProject, testPython, testSandbox } from "./support/env.ts";

const python = await testPython();
const sandbox = await testSandbox(python);
const macOS = process.platform === "darwin";
/** Changing `process.env` would not show in what a child process can read about us, but it is what `spawn` passes on by default. */
process.env["ANTHROPIC_API_KEY"] = "canary-key";

const shellFor = (project: string, limits: Partial<ShellLimits> = {}) => new Shell({ project, python, sandbox, limits: { graceMs: 1_000, freeBytes: 0, ...limits } });
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8");
const failsWith = (code: string) => (error: unknown) => error instanceof ShellError && error.code === code;

async function run(shell: Shell, command: string, options: Partial<ShellCommand> = {}): Promise<FinishedRun> {
  const prepared = await shell.prepare({ run: newUlid(systemRuntime), command, timeoutMs: 20_000, ...options });
  return await prepared.start();
}

/** Any process of this user whose command line has the marker. The marker is in the arguments of what the tests start. */
const alive = (marker: string) => execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\n").filter((line) => line.includes(marker) && !line.includes("/bin/ps"));

describe("a command", () => {
  test("runs in work/ and reports how it ended, what it wrote and which files it changed", PATIENT, async () => {
    const project = tempProject();
    mkdirSync(join(project, "work/sub"));
    writeFileSync(join(project, "work/old.txt"), "old");
    const shell = shellFor(project);
    const prepared = await shell.prepare({ run: newUlid(systemRuntime), command: 'pwd; echo problem >&2; echo new > made.txt; echo more >> ../notes.md; mv ../old.txt moved.txt; exit 3', dir: "sub", timeoutMs: 20_000 });
    assert.deepEqual(prepared.before.map(({ path }) => path), ["notes.md", "old.txt"]);
    const { profile, ...kind } = prepared.facts.sandbox;
    assert.deepEqual({ ...prepared.facts, sandbox: kind }, { dir: "sub", sandbox: { kind: sandbox.kind, version: sandbox.version }, env: prepared.facts.env, timeoutMs: 20_000, memoryLimited: sandbox.memoryLimited });
    assert.match(profile, /^sha256:/);
    assert.ok(!existsSync(join(project, "work/sub/made.txt")), "nothing runs before start(), so exec.started can be recorded first");

    const { exit, signal, stopped, timedOut, stdout, stderr, truncated, leftovers, changes, after } = await prepared.start();
    assert.deepEqual({ exit, signal, stopped, timedOut, truncated, leftovers }, { exit: 3, signal: undefined, stopped: undefined, timedOut: false, truncated: false, leftovers: 0 });
    assert.equal(text(stdout), `${join(project, "work/sub")}\n`);
    assert.equal(text(stderr), "problem\n");
    assert.deepEqual(changes, [
      { path: "notes.md", before: sha256("notes"), after: sha256("notesmore\n") }, { path: "old.txt", before: sha256("old"), after: null },
      { path: "sub/made.txt", before: null, after: sha256("new\n") }, { path: "sub/moved.txt", before: null, after: sha256("old") },
    ]);
    assert.deepEqual(await scanFolder(join(project, "work")), after);
    await assert.rejects(prepared.start(), /runs once/);
  });

  test("has a clean environment, no input and no more than the tools of the system", PATIENT, async () => {
    const project = tempProject();
    const { stdout } = await run(shellFor(project), 'env; cat; printf "%s\\n" "stdin ended"; python3 -c "import sys, tempfile; print(sys.executable, tempfile.mkdtemp())"; printf "a b\\n" | awk "{print \\$2}"');
    const lines = text(stdout).split("\n");
    const names = lines.slice(0, lines.indexOf("stdin ended")).map((line) => line.split("=")[0]).filter((name) => !["PWD", "SHLVL", "_", "OLDPWD", "__CF_USER_TEXT_ENCODING"].includes(name!)).sort();
    assert.deepEqual(names, ["GIT_CONFIG_NOSYSTEM", "HOME", "LANG", "PATH", "PYTHONDONTWRITEBYTECODE", "PYTHONNOUSERSITE", "TMPDIR", "TZ"]);
    assert.doesNotMatch(text(stdout), /canary/);
    assert.ok(lines.includes(`HOME=${join(project, "work/.home")}`));
    assert.match(lines.at(-3)!, new RegExp(`^${python.executable}3? ${join(project, "work/.tmp")}/`));
    assert.equal(lines.at(-2), "b");
  });

  test("reaches the shell exactly as it was written", PATIENT, async () => {
    const { stdout } = await run(shellFor(tempProject()), 'for f in one two; do echo "${f}.csv"; done; x=5; echo "$x ${x} ${x}% %h %% \\ $((x + 1))"; [ "$$" -gt 0 ] && echo number');
    assert.equal(text(stdout), "one.csv\ntwo.csv\n5 5 5% %h %% \\ 6\nnumber\n");
  });

  test("the recorded environment does not depend on where the project is", PATIENT, async () => {
    const facts = await Promise.all([tempProject(), tempProject()].map(async (project) => (await shellFor(project).prepare({ run: newUlid(systemRuntime), command: "true", timeoutMs: 1_000 })).facts));
    assert.deepEqual(facts[0], facts[1]);
  });

  test("stays inside work/, whatever `dir` says", PATIENT, async () => {
    const project = tempProject();
    symlinkSync(join(project, "library"), join(project, "work/link"));
    for (const dir of ["..", "../out", "/tmp", "sub/../..", "missing", "notes.md", "link", "link/"]) await assert.rejects(shellFor(project).prepare({ run: newUlid(systemRuntime), command: "true", dir, timeoutMs: 1_000 }), failsWith("path_forbidden"), dir);
    renameSync(join(project, "work"), join(project, "elsewhere"));
    symlinkSync(join(project, ".keraia"), join(project, "work"));
    await assert.rejects(run(shellFor(project), "true"), failsWith("path_forbidden"));
  });

  test("that cannot start says so, and the next one runs", PATIENT, async () => {
    const project = tempProject();
    const shell = shellFor(project);
    await assert.rejects(run(shell, "echo \0"), failsWith("sandbox_failed"));
    // Between the check and the start the folder becomes a link.
    const prepared = await shell.prepare({ run: newUlid(systemRuntime), command: "true", timeoutMs: 1_000 });
    renameSync(join(project, "work"), join(project, "elsewhere"));
    symlinkSync(join(project, ".keraia"), join(project, "work"));
    await assert.rejects(prepared.start(), failsWith("path_forbidden"));
    unlinkSync(join(project, "work"));
    renameSync(join(project, "elsewhere"), join(project, "work"));
    assert.equal((await run(shell, "true")).exit, 0);
  });

  test("that will not run after all makes room for the next", PATIENT, async () => {
    const shell = shellFor(tempProject());
    const prepared = await shell.prepare({ run: newUlid(systemRuntime), command: "echo x > ran", timeoutMs: 1_000 });
    await assert.rejects(run(shell, "true"), failsWith("busy"));
    prepared.cancel();
    await assert.rejects(prepared.start(), /runs once/);
    assert.ok(!(await run(shell, "true")).after!.some(({ path }) => path === "ran"));
    const second = await shell.prepare({ run: newUlid(systemRuntime), command: "sleep 0.5", timeoutMs: 5_000 });
    const running = second.start();
    second.cancel();
    await assert.rejects(run(shell, "true"), failsWith("busy"), "a command that runs is not cancelled this way");
    await running;
  });

  test("runs in a sandbox that the shell can name", async () => {
    assert.deepEqual(await shellFor(tempProject()).sandbox(), { active: true, kind: sandbox.kind, version: sandbox.version });
  });

  test("runs alone: a second one is refused until the first has ended", PATIENT, async () => {
    const shell = shellFor(tempProject());
    const first = run(shell, "sleep 0.5");
    await assert.rejects(run(shell, "true"), failsWith("busy"));
    await first;
    assert.equal((await run(shell, "true")).exit, 0);
  });
});

describe("the end of a command", () => {
  test("a timeout is announced with SIGTERM and enforced with SIGKILL", PATIENT, async () => {
    const shell = shellFor(tempProject());
    const polite = await run(shell, "trap 'echo cleaned up; exit 7' TERM; echo started; while :; do sleep 0.05; done", { timeoutMs: 500 });
    assert.deepEqual([polite.timedOut, polite.stopped, text(polite.stdout)], [true, "timeout", "started\ncleaned up\n"]);
    if (macOS) assert.equal(polite.exit, 7);
    const deaf = await run(shell, "trap '' TERM; echo started; while :; do sleep 0.05; done", { timeoutMs: 500 });
    assert.deepEqual([deaf.timedOut, text(deaf.stdout)], [true, "started\n"]);
    assert.ok(deaf.durationMs >= 500 && deaf.durationMs < 5_000, `${deaf.durationMs} ms`);
  });

  test("that came in time is not recorded as a timeout, however long the rest takes to go", PATIENT, async () => {
    const { exit, stopped, timedOut, leftovers } = await run(shellFor(tempProject(), { graceMs: 3_000 }), "sh -c 'trap \"\" TERM; sleep 30' & sleep 0.2", { timeoutMs: 2_000 });
    assert.deepEqual([exit, stopped, timedOut], [0, undefined, false]);
    if (macOS) assert.ok(leftovers > 0);
  });

  test("a stopped command does not go on with its next line", PATIENT, async () => {
    const project = tempProject();
    // Several levels, because each shell would go on as soon as it sees that the program it waits for is gone.
    const command = "sh -c 'sh -c \"sleep 20; echo 1 > next1\"; echo 2 > next2'; echo 3 > next3";
    for (let i = 0; i < 10; i++) {
      const { stopped, changes } = await run(shellFor(project), command, { timeoutMs: 150 });
      assert.deepEqual([stopped, changes], ["timeout", []]);
    }
  });

  test("an abort ends it, also before it has started", PATIENT, async () => {
    const shell = shellFor(tempProject());
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 300);
    const stopped = await run(shell, "echo partial; sleep 20", { abort: abort.signal });
    assert.deepEqual([stopped.stopped, stopped.timedOut, text(stopped.stdout)], ["aborted", false, "partial\n"]);
    assert.equal((await run(shell, "sleep 20", { abort: AbortSignal.abort() })).stopped, "aborted");
  });

  test("one that is aborted while it starts is gone when the run is over", { timeout: 300_000 }, async () => {
    const shell = shellFor(tempProject());
    // On Linux 1 of 160 lived on: the first process of the namespace had left the group and did not yet die with its parent.
    for (let i = 0; i < (macOS ? 20 : 200); i++) {
      const [marker, abort] = [`keraia-early-${newUlid(systemRuntime)}`, new AbortController()];
      setTimeout(() => abort.abort(), i % 40);
      const { stopped } = await run(shell, `echo x; sleep 8; : ${marker}`, { abort: abort.signal });
      assert.deepEqual([stopped, alive(marker)], ["aborted", []], `aborted after ${i % 40} ms`);
    }
  });

  // Every way out of a process group that edge case AL-45 measured, and a lost environment on top.
  const escapes: [name: string, command: (marker: string) => string][] = [
    ["a background job", (m) => `sh -c 'sleep 2; echo late > late.txt' ${m} &`],
    ["a job that ignores SIGHUP", (m) => `(trap '' HUP; sh -c 'sleep 2; echo late > late.txt' ${m}) & echo done`],
    ["a job in its own group", (m) => `set -m; sh -c 'sleep 2; echo late > late.txt' ${m} &`],
    ["deaf to SIGTERM", (m) => `sh -c 'trap "" TERM; sleep 2; echo late > late.txt' ${m} &`],
    ["setsid after a double fork, without an environment", (m) => `python3 -c "
import os
if os.fork(): os._exit(0)
os.setsid()
if os.fork(): os._exit(0)
os.execve('/bin/sh', ['sh', '-c', 'sleep 2; echo late > late.txt', '${m}'], {})"`],
    // The portable Python that uv installs on Linux has no `setsid` here, so there it is a new group.
    ["posix_spawn into a new session or group", (m) => `python3 -c "
import os
os.posix_spawn('/bin/sh', ['sh', '-c', 'sleep 2; echo late > late.txt', '${m}'], {}, ${macOS ? "setsid=True" : "setpgroup=0"})"`],
    ["chains in which every process forks and is gone at once", (m) => `for i in 1 2 3 4 5; do python3 -c "
import os, time
end = time.monotonic() + 2
while time.monotonic() < end:
    if os.fork(): os._exit(0)
    os.setsid()
open('late.txt', 'w').write('late')" ${m} & done; sleep 0.3`],
  ];
  for (const [name, command] of escapes) {
    test(`nothing it started survives: ${name}`, PATIENT, async () => {
      const project = tempProject();
      const marker = `keraia-escape-${newUlid(systemRuntime)}`;
      const shell = shellFor(project, { graceMs: 200 });
      const started = performance.now();
      const { exit, leftovers, changes } = await run(shell, command(marker));
      assert.ok(performance.now() - started < 1_900, "a job that holds the output open does not hold up the turn");
      assert.equal(exit, 0);
      // In a PID namespace the end of the command is the end of all, so there is nobody left to count.
      if (macOS) assert.ok(leftovers > 0);
      assert.deepEqual(alive(marker), []);
      assert.deepEqual(changes, []);
      await sleep(2_200);
      assert.ok(!existsSync(join(project, "work/late.txt")));
    });
  }

  test("a command dies with the server, even with one that was killed", PATIENT, async () => {
    const project = tempProject();
    const marker = `keraia-orphan-${newUlid(systemRuntime)}`;
    const server = spawn(process.execPath, [join(import.meta.dirname, "support/shell-child.ts"), project, python.executable, `sh -c 'while :; do echo x >> ticks; sleep 0.02; done' ${marker} & wait`], { stdio: ["ignore", "pipe", "inherit"] });
    const ticks = join(project, "work/ticks");
    while (!existsSync(ticks)) {
      assert.equal(server.exitCode, null);
      await sleep(50);
    }
    assert.ok(alive(marker).length > 0);
    server.kill("SIGKILL");
    await once(server, "exit");
    await sleep(1_500);
    assert.deepEqual(alive(marker), []);
    const { size } = statSync(ticks);
    await sleep(300);
    assert.equal(statSync(ticks).size, size);
  });

  test("WORK-03 a server that is killed in the moment in which a command starts leaves no command behind", PATIENT, async () => {
    const project = tempProject();
    const marker = `keraia-orphan-${newUlid(systemRuntime)}`;
    const server = spawn(process.execPath, [join(import.meta.dirname, "support/shell-child.ts"), project, python.executable, `echo x > ran; sh -c 'sleep 20; echo x > ran' ${marker}`, "starting"], { stdio: ["ignore", "ignore", "inherit"] });
    const [, signal] = await once(server, "exit") as [unknown, string];
    assert.equal(signal, "SIGKILL");
    await sleep(1_500);
    assert.deepEqual([existsSync(join(project, "work/ran")), alive(marker)], [false, []]);
  });

  test("a run of an earlier server is found by its ID, and nothing else is touched", PATIENT, async () => {
    const project = tempProject();
    const [mine, other] = [newUlid(systemRuntime), newUlid(systemRuntime)];
    const start = (run: string) => sandbox.start({ command: ["/bin/sh", "-c", `: > ${run}; sleep 30; : keraia-${run}`], env: {}, confinement: { read: [], write: [join(project, "work")], protect: [], programs: "any", cwd: join(project, "work") }, tag: run, memoryBytes: 2 ** 30, stdin: "ignore" });
    const [, second] = [await start(mine), await start(other)];
    while (![mine, other].every((run) => existsSync(join(project, "work", run)))) await sleep(20);
    assert.ok((await shellFor(project).endLeftovers(mine)) > 0);
    assert.deepEqual([alive(`keraia-${mine}`).length, alive(`keraia-${other}`).length > 0], [0, true]);
    await second.end();
    assert.equal(await shellFor(project).endLeftovers(mine), 0);
  });
});

describe("limits", () => {
  test("a flood of output is read to the end and kept in part", PATIENT, async () => {
    const shell = shellFor(tempProject(), { keepBytes: 1_000 });
    const { stdout, stderr, truncated, dropped, exit } = await run(shell, "head -c 30000000 /dev/zero | tr '\\0' a; printf END; echo short >&2");
    assert.deepEqual([exit, truncated, dropped, text(stderr)], [0, true, 30_000_003 - 2_000, "short\n"]);
    assert.equal(text(stdout), `${"a".repeat(1_000)}\n[part of the output was not kept]\n${"a".repeat(997)}END`);
    assert.doesNotMatch(text(stdout), /\d/, "the note about the gap has no number that could be taken for a result");
  });

  test("memory", PATIENT, async (t) => {
    const { stopped, exit, signal, after } = await run(shellFor(tempProject(), { memoryBytes: 200 * 1024 ** 2 }), "python3 -c \"\nimport time\nkept = []\nfor i in range(40):\n    kept.append(bytearray(b'x') * (50 << 20))\n    time.sleep(0.1)\nopen('survived', 'w')\"");
    if (!macOS && !sandbox.memoryLimited) return t.skip("no systemd user session here, so there is no memory limit, and exec.started says so");
    assert.ok(!after!.some(({ path }) => path === "survived"));
    if (macOS) assert.deepEqual([stopped, signal], ["memory", "SIGKILL"]);
    else assert.notEqual(exit, 0);
  });

  test("hold on when the process that watches them is lost", { ...PATIENT, skip: macOS ? false : "the kernel does this on Linux" }, async () => {
    const shell = shellFor(tempProject(), { memoryBytes: 200 * 1024 ** 2 });
    const running = run(shell, "python3 -c \"\nimport time\ntime.sleep(3)\nkept = []\nfor i in range(40):\n    kept.append(bytearray(b'x') * (50 << 20))\n    time.sleep(0.1)\nopen('survived', 'w')\"");
    const guards = () => execFileSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,command="], { encoding: "utf8" }).split("\n").map((line) => line.trim().split(/\s+/)).filter((words) => words[1] === String(process.pid) && words.includes("keraia_workers.guard")).map(([pid]) => Number(pid));
    await sleep(1_500);
    const lost = guards();
    assert.ok(lost.length > 0);
    for (const pid of lost) process.kill(pid, "SIGKILL");
    const { stopped, after } = await running;
    assert.deepEqual([stopped, after!.map(({ path }) => path)], ["memory", ["notes.md"]]);
  });

  test("processes, files and free space", PATIENT, async () => {
    const project = tempProject();
    const forks = await run(shellFor(project, { processes: 30, graceMs: 0 }), 'python3 -c "\nimport os, time\nn = 0\ntry:\n    while n < 500:\n        if os.fork() == 0: time.sleep(20); os._exit(0)\n        n += 1\nexcept OSError: pass\nprint(n, flush=True)\nos._exit(0)"');
    const count = Number(text(forks.stdout));
    assert.ok(count > 0 && count < 100, text(forks.stdout));
    const file = await run(shellFor(project, { fileBytes: 1 << 20 }), "head -c 5000000 /dev/zero > big; wc -c < big");
    assert.equal(text(file.stdout).trim(), String(1 << 20));

    if (!macOS) {
      const temporary = await run(shellFor(project), "head -c 300000000 /dev/zero > /tmp/x; wc -c < /tmp/x");
      assert.equal(text(temporary.stdout).trim(), String(2 ** 28), "/tmp is memory, so it is small");
    }
    const { bavail, bsize } = statfsSync(project);
    const full = await run(shellFor(project, { freeBytes: bavail * bsize - 100 * 1024 ** 2 }), "i=0; while [ $i -lt 400 ]; do i=$((i+1)); head -c 4000000 /dev/zero > fill$i; sleep 0.02; done", { timeoutMs: 40_000 });
    assert.equal(full.stopped, "disk_low");
    await assert.rejects(run(shellFor(project, { freeBytes: 2 ** 52 }), "true"), failsWith("disk_low"));
  });
});

describe("the manifest", () => {
  test("lists regular files only, by content, and never follows or waits for what a command has left", PATIENT, async () => {
    const project = tempProject();
    const work = join(project, "work");
    const { after, changes } = await run(shellFor(project), "mkfifo pipe; ln -s ../.keraia/ledger/events.jsonl ledger; ln -s /etc deep; mkdir -p a/b; echo 1 > a/b/c; ln notes.md second-name; touch -t 202001010000 a/b/c; printf x > \"$(printf 'odd\\nname\\033[0m')\"");
    assert.deepEqual(after!.map(({ path }) => path), ["a/b/c", "notes.md", "odd\nname\u001b[0m", "second-name"]);
    assert.deepEqual(after!.find(({ path }) => path === "second-name"), { path: "second-name", sha256: sha256("notes"), bytes: 5 });
    assert.equal(changes.length, 3);
    const same = await run(shellFor(project), "cp -p a/b/c time; printf 2 | dd of=a/b/c conv=notrunc 2>/dev/null; touch -r time a/b/c");
    assert.deepEqual(same.changes.map(({ path }) => path), ["a/b/c", "time"], "the same size and time do not hide a change");
    assert.equal(readFileSync(join(work, "a/b/c"), "utf8"), "2\n");
  });

  test("a second name of a protected file stops the command before it starts", PATIENT, async () => {
    const project = tempProject();
    linkSync(join(project, "library/paper.pdf"), join(project, "work/paper.pdf"));
    await assert.rejects(run(shellFor(project), "echo x >> paper.pdf"), failsWith("manifest_failed"));
    assert.equal(readFileSync(join(project, "library/paper.pdf"), "utf8"), "paper");
  });

  test("has a file that a command has made unreadable", PATIENT, async () => {
    const project = tempProject();
    const shell = shellFor(project);
    const { changes } = await run(shell, "mkdir closed; echo made > closed/paper.pdf; chmod 0 closed/paper.pdf closed; echo made > own.pdf; chmod 0 own.pdf");
    const made = sha256("made\n");
    assert.deepEqual(changes, [{ path: "closed/paper.pdf", before: null, after: made }, { path: "own.pdf", before: null, after: made }], "or a file of the agent could later pass for a source");
    // The same after a crash, when nobody took the list at the end of the command.
    chmodSync(join(project, "work/closed"), 0);
    assert.deepEqual((await shell.files()).map(({ path }) => path), ["closed/paper.pdf", "notes.md", "own.pdf"]);
  });

  test("can be taken without a command, and changes no rights while one runs", PATIENT, async () => {
    const project = tempProject();
    const shell = shellFor(project);
    assert.deepEqual(await shell.files(), await scanFolder(join(project, "work")));
    const prepared = await shell.prepare({ run: newUlid(systemRuntime), command: "true", timeoutMs: 1_000 });
    chmodSync(join(project, "work/notes.md"), 0);
    if (process.getuid!() !== 0) await assert.rejects(shell.files(), /EACCES/);
    assert.equal(statSync(join(project, "work/notes.md")).mode & 0o777, 0, "the path could be a link to something else by then");
    prepared.cancel();
    assert.equal((await shell.files()).length, 1);
  });

  test("is complete or an error", PATIENT, async () => {
    const dir = tempDir();
    for (const name of ["a", "b", "c"]) writeFileSync(join(dir, name), name);
    await assert.rejects(scanFolder(dir, { files: 2, bytes: 100 }), /more than 2 files/);
    await assert.rejects(scanFolder(dir, { files: 5, bytes: 2 }), /2 bytes/);
    assert.equal((await scanFolder(dir)).length, 3);
    if (process.getuid!() === 0) return;
    chmodSync(join(dir, "b"), 0);
    await assert.rejects(scanFolder(dir), /"b": cannot be read: EACCES/);
    const flooded = await run(shellFor(tempProject(), { manifest: { files: 2, bytes: 100 } }), "echo x > a; echo x > b; echo x > c; echo done; exit 3");
    assert.deepEqual([flooded.after, flooded.changes, flooded.exit, Buffer.from(flooded.stdout).toString()], [undefined, [], 3, "done\n"], "what is known of the run is not lost with the list");
    assert.match(flooded.unlisted!, /more than 2 files/);
  });
});
