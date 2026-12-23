// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { VerifyReport, check } from "@keraia/schema";
import { verifyBundle } from "../../src/verify/index.ts";
import { tempDir } from "../../../kernel/test/support/env.ts";
import { Random } from "../../../kernel/test/support/random.ts";
import { type Made, checkBench } from "./support/bench.ts";
import { codes } from "./support/damage.ts";
import { Forgery, type Piece, assemble, piecesOf, verifyBytes } from "./support/forge.ts";

const made: Promise<Made> = checkBench().bundle();
const pieces = async (): Promise<Piece[]> => piecesOf((await made).bytes);
const said = async (bytes: Uint8Array): Promise<string[]> => codes(await verifyBytes(bytes));

describe("a bundle that wants to do harm", () => {
  test("no change of a single byte passes, wherever it is", async () => {
    const { bytes } = await made;
    const random = new Random(11);
    // The last byte, every part of the first headers, and places all over the file.
    const places = [...Array(40).keys(), bytes.length - 1, bytes.length - 22, ...Array.from({ length: 160 }, () => random.int(0, bytes.length - 1))];
    for (const at of places) {
      const changed = Uint8Array.from(bytes);
      changed[at]! ^= 1 << random.int(0, 7);
      const answer = await verifyBytes(changed);
      assert.equal(answer.exit, 1, `byte ${at}`);
      assert.ok(check(VerifyReport, answer).ok);
    }
  });

  test("no file that is cut off, doubled or made of noise does more than fail", async () => {
    const { bytes } = await made;
    const random = new Random(12);
    for (let i = 0; i < 60; i++) {
      const [from, to] = [random.int(0, bytes.length), random.int(0, bytes.length)].sort((a, b) => a - b) as [number, number];
      const file = random.pick<Uint8Array>([
        bytes.subarray(0, from), bytes.subarray(from), bytes.subarray(from, to), Buffer.concat([bytes, bytes]), Buffer.concat([bytes.subarray(0, to), bytes.subarray(from)]),
        random.bytes(Math.min(to - from, 100_000)), Buffer.concat([bytes.subarray(0, from), bytes.subarray(to)]),
      ]);
      const answer = await verifyBytes(file);
      assert.equal(answer.exit, file.length === bytes.length && Buffer.compare(file, bytes) === 0 ? 0 : 1);
    }
    for (const empty of [new Uint8Array(), Buffer.from("PK"), Buffer.from("PK\u0005\u0006")]) assert.deepEqual(await said(empty), ["container/not_an_archive breaks"]);
  });

  test("sizes that are lies cost neither memory nor time", async () => {
    const all = await pieces();
    const before = process.memoryUsage.rss();
    for (const size of [0xffffffff, 0xfffffffe, 0x7fffffff, 0x80000000]) for (const at of [0, 5, all.length - 1]) {
      const start = performance.now();
      assert.ok((await said(assemble(all.map((piece, i) => (i === at ? { ...piece, size } : piece)))))[0]!.startsWith("container/"));
      assert.ok(performance.now() - start < 2000);
    }
    assert.ok(process.memoryUsage.rss() - before < 512 * 1024 * 1024);
  });

  test("a file of many gigabytes with nothing in it is refused without being read into memory", async () => {
    const path = join(tempDir(), "large.zip");
    writeFileSync(path, "");
    truncateSync(path, 5 * 2 ** 30);
    const start = performance.now();
    assert.equal((await verifyBundle(path)).exit, 1);
    assert.ok(performance.now() - start < 2000, "it is too large by its size alone");
  });

  test("names lead nowhere, in an archive or out of it, and nothing is written", async () => {
    const all = await pieces();
    const top = all[0]!.name.split("/")[0]!;
    const names = [`${top}/../../evil`, "/evil", `${top}/data/blobs/sha256/../../../evil`, `${top}\\evil`, "C:\\evil", `${top}//evil`, `${top}/./evil`, `${top}/evil\u0000.txt`, `${top}/\u202etxt.exe`, `${top}/${"a".repeat(300)}`, `${top}/`, ""];
    const here = readdirSync(process.cwd());
    for (const name of names) assert.equal((await verifyBytes(assemble([...all, { name, content: Buffer.from("evil") }]))).exit, 1, JSON.stringify(name));
    assert.deepEqual(readdirSync(process.cwd()), here);
    assert.equal(existsSync("/evil"), false);
  });

  test("texts that are nested without end, or lines without end, are findings", async () => {
    const f = () => made.then((one) => new Forgery(one));
    for (const text of ["[".repeat(200_000), `${"{\"a\":".repeat(50_000)}1${"}".repeat(50_000)}`]) {
      const head = await f();
      head.write("data/ledger/head.json", text);
      assert.ok(codes(await head.manifests().verify()).includes("container/limit_exceeded breaks"));
      const line = await f();
      line.edit("data/ledger/events.jsonl", (old) => `${old}${text}\n`);
      assert.equal((await line.manifests().verify()).exit, 1);
    }
  });

  test("a folder is never left through a link, and a pipe in it does not stop the reader", { timeout: 20_000 }, async () => {
    const honest = new Forgery(await made);
    const unpacked = () => honest.unpack();
    assert.equal((await verifyBundle(unpacked())).exit, 0);
    const linked = unpacked();
    symlinkSync("/etc", join(linked, "data/elsewhere"));
    assert.ok(codes(await verifyBundle(linked)).includes("container/special_file breaks"));
    const loop = unpacked();
    symlinkSync(loop, join(loop, "data/again"));
    assert.ok(codes(await verifyBundle(loop)).includes("container/special_file breaks"));
    const pipe = unpacked();
    execFileSync("mkfifo", [join(pipe, "data/pipe")]);
    assert.ok(codes(await verifyBundle(pipe)).includes("container/special_file breaks"));
  });

  test("what cannot be read is no verdict", async () => {
    const folder = tempDir();
    const pipe = join(folder, "pipe");
    execFileSync("mkfifo", [pipe]);
    const secret = join(folder, "secret.zip");
    writeFileSync(secret, "PK");
    chmodSync(secret, 0);
    for (const path of [join(folder, "missing.zip"), pipe, "/dev/null", ...(process.getuid?.() === 0 ? [] : [secret])]) {
      const answer = await verifyBundle(path);
      assert.deepEqual([answer.exit, answer.exit === 3 && answer.error.code], [3, "unreadable"], path);
    }
  });
});
