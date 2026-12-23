// SPDX-License-Identifier: AGPL-3.0-only

// What the tests of BUNDLE share: the server of the tests of RELEASE with the real module on it, and both verifiers as
// anybody would start them.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { projectPaths } from "@keraia/kernel/project";
import type { Bench } from "../../../audit/test/verify/support/bench.ts";
import { createBundle } from "../../src/bundle/index.ts";
import type { Body, Job, Ok } from "../../src/contract/index.ts";
import { DOCUMENT, type Room, type RoomOptions, open } from "../release/support.ts";

export { DOCUMENT, LONG, copyOf, ledgerOf, newDocument, type Room } from "../release/support.ts";

const REPOSITORY = join(import.meta.dirname, "../../../..");

export const openWithBundles = (review: { root: string }, { modules, ...options }: RoomOptions = {}): Promise<Room> => open(review, { ...options, modules: { bundle: createBundle, ...modules } });

/** A project whose every result follows from recorded answers, so that a verifier can accept it, and a server on it. */
export function atRest(bench: Bench): { root: string; at: number } {
  bench.project.close();
  return { root: bench.project.paths.root, at: bench.runtime.now() + 60_000 };
}

/** A job and what became of it. */
export async function finished(room: Room, { job }: Pick<Ok<"exportBundle">, "job">): Promise<Job> {
  await room.ended(job.job);
  return (await room.client.call("getJob", { params: { job: job.job } })).ok();
}
export const ask = (room: Room, body: Partial<Body<"exportBundle">> = {}) => room.client.call("exportBundle", { body: { document: DOCUMENT, ...body } });
export async function exported(room: Room, body?: Partial<Body<"exportBundle">>): Promise<Required<Pick<NonNullable<Job["result"]>, "bundle" | "verification">>> {
  const job = await finished(room, (await ask(room, body)).ok());
  assert.equal(job.state, "succeeded", JSON.stringify([job, room.seams.log.entries]));
  return { bundle: job.result!.bundle!, verification: job.result!.verification! };
}
/** Both verifiers find nothing broken. */
export async function accepted(path: string): Promise<void> {
  for (const verify of [byKernel, byPython]) {
    const { code, said } = await verify(path);
    assert.ok(code === 0 || code === 2, `${code}: ${said}`);
  }
}

const run = (program: string, args: string[]) => new Promise<{ code: number; said: string }>((resolve) => {
  execFile(program, args, { cwd: REPOSITORY, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, maxBuffer: 1 << 26 }, (error, out, err) => { resolve({ code: error ? Number(error.code ?? -1) : 0, said: `${out}${err}` }); });
});
export const byKernel = (path: string) => run(process.execPath, [join(REPOSITORY, "packages/cli/src/kernel.ts"), REPOSITORY, "verify", path]);
export const byPython = (path: string) => run("python3", [join(REPOSITORY, "py/verify"), path]);

export const pathOf = (room: Pick<Room, "root">, { file }: { file: string }): string => join(room.root, file);
export const bundlesIn = (root: string): string[] => readdirSync(join(root, "bundles")).sort();
export const unfinishedIn = (root: string): string[] => readdirSync(join(projectPaths(root).jobs, "..")).filter((name) => name !== "jobs");

/** The files of an archive without its folder. The exporter stores them as they are, one after the other. */
export function contentOf(archive: string | Uint8Array): Map<string, string> {
  const bytes = Buffer.from(typeof archive === "string" ? readFileSync(archive) : archive);
  const files = new Map<string, string>();
  for (let at = 0; bytes.readUInt32LE(at) === 0x04034b50;) {
    const [sum, size, name, extra] = [bytes.readUInt32LE(at + 14), bytes.readUInt32LE(at + 22), bytes.readUInt16LE(at + 26), bytes.readUInt16LE(at + 28)];
    const start = at + 30 + name + extra;
    const content = bytes.subarray(start, start + size);
    assert.equal(crc32(content), sum);
    files.set(bytes.toString("utf8", at + 30, at + 30 + name).replace(/^[^/]*\//, ""), content.toString("utf8"));
    at = start + size;
  }
  return files;
}
