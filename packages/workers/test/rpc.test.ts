// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { LineReader } from "../src/rpc.ts";
import { WorkerPool, type PoolOptions } from "../src/index.ts";
import { startUnconfined } from "../src/sandbox.ts";
import { PATIENT, tempDir } from "./support/env.ts";

const lines = (reader: LineReader, ...chunks: (string | Buffer)[]) => chunks.flatMap((chunk) => [...reader.push(Buffer.from(chunk as string))].map(String));

describe("lines", () => {
  test("end at LF and nowhere else, wherever the chunks are cut", () => {
    const text = 'a\u2028b\u2029c\r\n{"é":"😀\u0085"}\n\nlast\n';
    const expected = ["a\u2028b\u2029c\r", '{"é":"😀\u0085"}', "", "last"];
    const bytes = Buffer.from(text);
    for (let size = 1; size <= bytes.length; size++) {
      const chunks = Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.subarray(i * size, (i + 1) * size));
      assert.deepEqual(lines(new LineReader(), ...chunks), expected, `chunks of ${size}`);
    }
    assert.deepEqual(lines(new LineReader(), "no end"), []);
  });

  test("that are too long are refused before they end", () => {
    const reader = new LineReader(10);
    assert.deepEqual(lines(reader, "0123456789\n", "01234", "56789"), ["0123456789"]);
    assert.throws(() => lines(reader, "x"), RangeError);
  });
});

/** A worker that misbehaves on request: see support/bad-worker.ts. No sandbox: the protocol is the same without one. */
function pool(first = "good", options: Partial<PoolOptions> = {}, dir = tempDir()): WorkerPool {
  return new WorkerPool({
    sandbox: null, version: "1", methods: ["do"], retryMs: [10, 10], downMs: 200, graceMs: 200,
    program: { command: [process.execPath, join(import.meta.dirname, "support/bad-worker.ts"), first, join(dir, "starts")], env: {}, memoryBytes: 2 ** 30, confinement: { read: [], write: [], protect: [], programs: "any", cwd: dir } },
    ...options,
  });
}
const ask = (workers: WorkerPool, what: string, deadlineMs = 5_000) => workers.request("do", { what }, deadlineMs);
const reasonOf = async (workers: WorkerPool, what: string, deadlineMs?: number) => {
  const outcome = await ask(workers, what, deadlineMs);
  return outcome.ok ? "ok" : outcome.reason;
};
const pidOf = async (workers: WorkerPool) => {
  const outcome = await ask(workers, "pid");
  assert.ok(outcome.ok);
  return outcome.result as number;
};

describe("a worker", () => {
  test("lives on from one request to the next", PATIENT, async () => {
    const workers = pool();
    const pid = await pidOf(workers);
    assert.deepEqual(await ask(workers, "echo"), { ok: true, result: { what: "echo", deadline_ms: 5_000 } });
    assert.equal(await pidOf(workers), pid);
    await workers.close();
    assert.throws(() => process.kill(pid, 0), "closed means gone");
    assert.equal(await reasonOf(workers, "echo"), "worker_unavailable");
  });

  const failures: [what: string, reason: string][] = [
    ["die", "crashed"], ["die halfway through a line", "crashed"], ["hang", "timeout"], ["no JSON", "invalid_output"], ["not UTF-8", "invalid_output"], ["another id", "invalid_output"], ["no id", "invalid_output"],
    ["result and error", "invalid_output"], ["neither result nor error", "invalid_output"], ["an array", "invalid_output"], ["an odd error", "invalid_output"], ["an endless line", "invalid_output"],
  ];
  for (const [what, reason] of failures) {
    test(`that answers with "${what}" is replaced, and the reason is ${reason}`, PATIENT, async () => {
      const workers = pool("good", { maxMessageBytes: 1 << 16 });
      const pid = await pidOf(workers);
      assert.equal(await reasonOf(workers, what, 300), reason);
      assert.throws(() => process.kill(pid, 0), "the old process is gone");
      assert.notEqual(await pidOf(workers), pid);
      await workers.close();
    });
  }

  test("that says something nobody asked for is not trusted with the next request", PATIENT, async () => {
    const workers = pool();
    const pid = await pidOf(workers);
    assert.equal(await reasonOf(workers, "echo, then a second answer"), "ok");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.notEqual(await pidOf(workers), pid);
    await workers.close();
  });

  test("that has just ended by itself can still be ended", PATIENT, async () => {
    const running = startUnconfined({ command: ["/bin/sh", "-c", "exit 0"], env: {}, confinement: { read: [], write: [], protect: [], programs: "any", cwd: "/" }, tag: "", memoryBytes: 0, stdin: "ignore" });
    // Nothing here can notice the end meanwhile, so the process is gone and not yet collected.
    execFileSync("/bin/sleep", ["0.5"]);
    assert.deepEqual(await running.end(), { left: 0, memoryExceeded: false });
    assert.equal(await running.signal("SIGTERM"), 0);
  });

  test("may refuse a request and goes on", PATIENT, async () => {
    const workers = pool();
    const pid = await pidOf(workers);
    const reasons = { [-32001]: "unsupported", [-32002]: "timeout", [-32003]: "crashed", [-32004]: "out_of_memory", [-32005]: "too_large", [-32603]: "crashed" };
    for (const [code, reason] of Object.entries(reasons)) assert.equal(await reasonOf(workers, `error ${code}`), reason);
    assert.equal(await pidOf(workers), pid);
    await workers.close();
  });

  test("that floods stderr is not blocked, and the end of it explains a crash", PATIENT, async () => {
    const workers = pool();
    const outcome = await ask(workers, "write a lot to stderr and die");
    assert.ok(!outcome.ok && outcome.reason === "crashed" && outcome.detail.endsWith("the reason") && outcome.detail.length <= 64 * 1024);
    await workers.close();
  });
});

describe("a pool", () => {
  test("tries again when a worker does not start, then rests before it tries once more", PATIENT, async () => {
    const workers = pool("dies twice");
    assert.equal(await reasonOf(workers, "echo"), "ok", "the third start works");
    await workers.close();

    const broken = pool("always dies");
    assert.equal(await reasonOf(broken, "echo"), "worker_unavailable");
    const started = performance.now();
    assert.equal(await reasonOf(broken, "echo"), "worker_unavailable");
    assert.ok(performance.now() - started < 20, "no process is started while the pool is down");
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(await reasonOf(broken, "echo"), "worker_unavailable");
    assert.ok(performance.now() - started > 270, "and then it is tried again");
    await broken.close();
  });

  test("does not use a worker of another protocol or version, or without the method", PATIENT, async () => {
    for (const first of ["protocol 2", "version 2", "no methods", "silent"]) {
      const workers = pool(first, { retryMs: [], handshakeMs: 1_000 });
      const outcome = await ask(workers, "echo");
      assert.ok(!outcome.ok && outcome.reason === "worker_unavailable", first);
      await workers.close();
    }
  });

  test("starts the clock of a request when a worker takes it, and answers each one", PATIENT, async () => {
    const workers = pool("good", { size: 2 });
    const outcomes = await Promise.all(Array.from({ length: 8 }, () => ask(workers, "take 150 ms", 400)));
    assert.deepEqual(outcomes.map(({ ok }) => ok), Array<boolean>(8).fill(true), "the last ones wait longer than their deadline");
    assert.equal(new Set(await Promise.all([pidOf(workers), pidOf(workers)])).size, 2);
    await workers.close();
  });

  test("that is closed while a worker starts leaves no process behind", PATIENT, async () => {
    for (const first of ["slow", "silent", "always dies"]) for (const use of [(workers: WorkerPool) => ask(workers, "echo"), (workers: WorkerPool) => workers.hello()]) {
      const dir = tempDir();
      const workers = pool(first, { retryMs: [100, 100] }, dir);
      const answer = use(workers);
      while (!existsSync(join(dir, "pid"))) await sleep(10);
      await workers.close();
      const gone = (pid: string) => assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
      const pid = readFileSync(join(dir, "pid"), "utf8");
      assert.match(pid, /^\d+$/);
      gone(pid);
      assert.deepEqual(await answer.then((result) => (typeof result === "string" ? result : "detail" in result && result.detail)), "the pool is closed", first);
      await sleep(250);
      assert.equal(readFileSync(join(dir, "pid"), "utf8"), pid, "and none is started later");
    }
  });

  test("never has more workers than it may, also when it is asked what they are", PATIENT, async () => {
    const dir = tempDir();
    const workers = pool("good", {}, dir);
    const [hello, , again] = await Promise.all([workers.hello(), ask(workers, "take 150 ms"), workers.hello(), ask(workers, "echo")]);
    assert.ok(typeof hello === "object" && hello.version === "1");
    assert.deepEqual(again, hello);
    assert.equal(readFileSync(join(dir, "starts"), "utf8"), "1");
    const busy = ask(workers, "take 150 ms");
    const started = performance.now();
    assert.deepEqual(await workers.hello(), hello);
    assert.ok(performance.now() - started < 100, "a worker that is at work need not be asked again");
    await busy;
    await workers.close();
  });

  test("refuses what it cannot queue, and closing it answers those who wait", PATIENT, async () => {
    const workers = pool("good", { maxWaiting: 1 });
    await pidOf(workers); // from here on it is ready, however long the start has taken
    const [running, waiting, refused] = [ask(workers, "hang", 60_000), ask(workers, "echo"), ask(workers, "echo")];
    assert.equal((await refused).ok, false);
    await workers.close();
    const answers = await Promise.all([running, waiting]);
    assert.deepEqual(answers.map((answer) => !answer.ok && answer.reason), ["crashed", "worker_unavailable"]);
  });
});
