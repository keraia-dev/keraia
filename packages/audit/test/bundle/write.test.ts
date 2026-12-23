// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { chmodSync, closeSync, cpSync, existsSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { BundleError, type BundlePlan, type BundleProject, planBundle, publishBundle, writeBundle } from "../../src/bundle/index.ts";
import { BlobStore, Ledger, jcs, newUlid, sha256 } from "../../../kernel/src/core/index.ts";
import { verifyBundle } from "../../src/verify/index.ts";
import { KERNEL } from "../../../kernel/test/document/support/desk.ts";
import { fakeRuntime, tempDir } from "../../../kernel/test/support/env.ts";
import { assertOthersWork, checkBench } from "../verify/support/bench.ts";

const sync = () => {};
const isRefused = (code: string) => (error: unknown) => error instanceof BundleError && error.code === code;

/** A check with one very long answer of a registry, longer than what is held in memory. */
async function longProject(length = 9 * 1024 * 1024): Promise<{ project: BundleProject; plan: BundlePlan; store: BlobStore; body: ReturnType<BlobStore["put"]> }> {
  const runtime = fakeRuntime(3);
  const root = tempDir();
  const store = new BlobStore(join(root, "blobs"), runtime);
  const body = store.put(jcs({ message: "x".repeat(length) }), { class: "public" });
  const entries = store.put(jcs([]), { class: "public" });
  const ledger = Ledger.create(join(root, "ledger"), [
    { type: "project.initialized", actor: KERNEL, data: { kind: "check-bib", name: "refs.bib", format: "keraia/ledger@1" } },
    { type: "bibliography.recorded", actor: KERNEL, data: { bibliography: newUlid(runtime), file: sha256("x"), format: "bib", parser: "bibliography@1", count: 0, entries } },
    { type: "source.registered", actor: KERNEL, doc: null, data: { source: "doi:10.1000/long", aliases: [], csl: body, cslOrigin: "registry", via: "registry", responses: [] } },
    { type: "session.ended", actor: KERNEL, doc: null, data: { reason: "completed" } },
  ], { runtime });
  ledger.close();
  const { seq, hash } = ledger.events.at(-1)!;
  const project = { events: join(root, "ledger/events.jsonl"), blobs: join(root, "blobs"), head: { seq, hash } };
  return { project, plan: await planBundle(project, {}), store, body };
}

describe("writing a bundle", () => {
  test("gives the same bytes every time, also for contents that are longer than what is held", async () => {
    for (const plan of [await planBundle(checkBench().project, {}), (await longProject()).plan]) {
      const folder = tempDir();
      const seen: number[] = [];
      const [first, second] = [await writeBundle(plan, join(folder, "a"), { sync }), await writeBundle(plan, join(folder, "b"), { sync, onProgress: (bytes) => seen.push(bytes) })];
      assert.deepEqual(first, second);
      const bytes = readFileSync(join(folder, "a"));
      assert.deepEqual([bytes.length, sha256(bytes)], [plan.bytes, first.sha256]);
      assert.ok(bytes.equals(readFileSync(join(folder, "b"))));
      assert.equal(seen.at(-1), plan.bytes);
      assert.deepEqual(seen, seen.toSorted((a, b) => a - b));
      assert.equal(statSync(join(folder, "a")).mode & 0o777, 0o600);
    }
  });

  test("leaves no file behind when it is interrupted, wherever that happens", async () => {
    const { plan } = await longProject();
    const folder = tempDir();
    const file = join(folder, "half.zip");
    for (const at of [0, 1, 3]) {
      const stop = new AbortController();
      let pieces = 0;
      await assert.rejects(writeBundle(plan, file, { sync, signal: stop.signal, onProgress: () => { if (pieces++ === at) stop.abort(new Error("enough")); } }), /enough/);
      assert.deepEqual(readdirSync(folder), [], `after ${at} pieces`);
    }
    // A full disk, as far as a test can have one.
    await assert.rejects(writeBundle(plan, file, { sync: () => { throw Object.assign(new Error("no space left"), { code: "ENOSPC" }); } }), /no space left/);
    assert.deepEqual(readdirSync(folder), []);
    await writeBundle(plan, file, { sync });
    assert.deepEqual(readdirSync(folder), ["half.zip"]);
  });

  test("ends with an error and no file when a blob was changed or lost since the plan", async () => {
    for (const length of [100, 9 * 1024 * 1024]) {
      const { plan, store, body } = await longProject(length);
      const file = join(tempDir(), "x.zip");
      const path = store.path(body.sha256);
      const bytes = readFileSync(path);
      cpSync(path, `${path}.kept`);
      bytes[50]! ^= 1;
      chmodSync(path, 0o600);
      writeFileSync(path, bytes);
      await assert.rejects(writeBundle(plan, file, { sync }), isRefused("blob_corrupt"));
      writeFileSync(path, bytes.subarray(1));
      await assert.rejects(writeBundle(plan, file, { sync }), isRefused("blob_corrupt"));
      rmSync(path);
      await assert.rejects(writeBundle(plan, file, { sync }), isRefused("blob_missing"));
      assert.equal(existsSync(file), false);
    }
  });

  test("notices a blob that changes between the two times that a long one is read", async () => {
    const { plan, store, body } = await longProject();
    const file = join(tempDir(), "x.zip");
    const path = store.path(body.sha256);
    chmodSync(path, 0o600);
    let isChanged = false;
    // The first piece reaches the disk when the second reading has begun.
    const change = () => { if (!isChanged) { isChanged = true; const fd = openSync(path, "r+"); writeSync(fd, "y", statSync(path).size - 100); closeSync(fd); } };
    await assert.rejects(writeBundle(plan, file, { sync, onProgress: change }), isRefused("blob_corrupt"));
    assert.ok(isChanged && !existsSync(file));
  });

  test("never writes over a file, and does not remove one that was there", async () => {
    const plan = await planBundle(checkBench().project, {});
    const folder = tempDir();
    writeFileSync(join(folder, "mine"), "mine");
    symlinkSync(join(folder, "elsewhere"), join(folder, "link"));
    for (const name of ["mine", "link"]) await assert.rejects(writeBundle(plan, join(folder, name), { sync }), isRefused("exists"));
    assert.equal(readFileSync(join(folder, "mine"), "utf8"), "mine");
    assert.deepEqual(readdirSync(folder).sort(), ["link", "mine"]);
  });

  test("lets others work meanwhile", async () => {
    const { plan } = await longProject(40 * 1024 * 1024);
    await assertOthersWork(() => writeBundle(plan, join(tempDir(), "x"), { sync }));
  });
});

describe("giving a bundle its name", () => {
  const written = async (): Promise<{ folder: string; file: string }> => {
    const folder = tempDir();
    const file = join(folder, "new.tmp");
    await writeBundle(await planBundle(checkBench().project, {}), file, { sync });
    return { folder, file };
  };

  test("happens in one step, and the name was free", async () => {
    const { folder, file } = await written();
    assert.equal(publishBundle(file, join(folder, "a.zip"), { sync }), "published");
    assert.deepEqual(readdirSync(folder), ["a.zip"]);
    assert.equal((await verifyBundle(join(folder, "a.zip"))).exit, 0);
  });

  test("never replaces another file, and says when it is the same one", async () => {
    const { folder, file } = await written();
    cpSync(file, join(folder, "same.zip"));
    writeFileSync(join(folder, "other.zip"), "mine");
    symlinkSync(join(folder, "same.zip"), join(folder, "link.zip"));
    for (const name of ["other.zip", "link.zip"]) assert.throws(() => publishBundle(file, join(folder, name), { sync }), isRefused("exists"));
    assert.equal(readFileSync(join(folder, "other.zip"), "utf8"), "mine");
    assert.ok(existsSync(file), "whoever could not publish it still has it");
    assert.equal(publishBundle(file, join(folder, "same.zip"), { sync }), "same");
    assert.deepEqual(readdirSync(folder).sort(), ["link.zip", "other.zip", "same.zip"]);
  });
});
