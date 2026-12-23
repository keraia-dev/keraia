// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { existsSync, fstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { type BlobLabel, BlobRef, check } from "@keraia/schema";
import { BlobError, BlobStore, sha256, systemRuntime } from "../../src/core/index.ts";
import { tempDir } from "../support/env.ts";
import { forAll } from "../support/random.ts";

describe("blob store", () => {
  test("stores bytes under their hash and returns a labelled reference", () => {
    const dir = tempDir();
    const store = new BlobStore(dir);
    const bytes = new TextEncoder().encode("hello");
    const ref = store.put(bytes, { class: "source_text", sources: ["acl:P19-1001"] });
    assert.deepEqual(ref, { sha256: sha256("hello"), class: "source_text", sources: ["acl:P19-1001"] });
    assert.ok(check(BlobRef, ref).ok);
    const hex = ref.sha256.slice(7);
    assert.equal(readFileSync(join(dir, "sha256", hex.slice(0, 2), hex.slice(2)), "utf8"), "hello");
    assert.deepEqual(store.get(ref), bytes);
    assert.ok(store.has(ref.sha256));
    assert.ok(!store.has(sha256("other")));
  });

  test("leaves no temporary files behind and does not rewrite an existing blob", () => {
    const dir = tempDir();
    const store = new BlobStore(dir);
    const ref = store.put("same", { class: "public" });
    const path = store.path(ref.sha256);
    const before = statSync(path).ino;
    store.put("same", { class: "public" });
    assert.equal(statSync(path).ino, before);
    const names = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => statSync(join(dir, name)).isFile());
    assert.equal(names.length, 1);
  });

  test("a damaged or missing blob is an error on read, never data", () => {
    const store = new BlobStore(tempDir());
    const ref = store.put("original", { class: "public" });
    writeFileSync(store.path(ref.sha256), "0riginal");
    assert.throws(() => store.get(ref), (error: unknown) => error instanceof BlobError && error.code === "corrupt");
    assert.throws(() => store.get({ sha256: sha256("never stored"), class: "public" }), (error: unknown) => error instanceof BlobError && error.code === "missing");
  });

  test("storing the right bytes again heals a damaged blob", () => {
    const store = new BlobStore(tempDir());
    const ref = store.put("original", { class: "public" });
    writeFileSync(store.path(ref.sha256), "0riginal");
    store.put("original", { class: "public" });
    assert.equal(new TextDecoder().decode(store.get(ref)), "original");
  });

  test("a project that was moved or deleted does not come back in part", () => {
    const project = join(tempDir(), "project");
    mkdirSync(join(project, "internal"), { recursive: true });
    const store = new BlobStore(join(project, "internal", "blobs"));
    store.put("before", { class: "public" });
    for (const leave of [() => renameSync(project, `${project}-moved`), () => {}]) {
      leave();
      assert.throws(() => store.put("after", { class: "public" }), { code: "ENOENT" });
      assert.throws(() => new BlobStore(join(project, "internal", "blobs")).put("after", { class: "public" }), { code: "ENOENT" });
      assert.ok(!existsSync(project));
      // Then an empty folder has its name, like a mount point whose volume is gone.
      mkdirSync(project, { recursive: true });
      assert.throws(() => store.put("after", { class: "public" }), { code: "ENOENT" });
      assert.deepEqual(readdirSync(project), []);
      rmSync(project, { recursive: true });
    }
  });

  test("everything between the store and the blob is synced before the hash is returned, whoever made it", () => {
    const dir = join(tempDir(), "blobs");
    const synced: number[] = [];
    const runtime = { ...systemRuntime, sync: (fd: number) => { synced.push(fstatSync(fd).ino); } };
    const ref = new BlobStore(dir, runtime).put("text", { class: "public" });
    const path = new BlobStore(dir).path(ref.sha256);
    const names = [dirname(dir), dir, dirname(dirname(path)), path, dirname(path)].map((place) => statSync(place).ino);
    assert.deepEqual(synced, names, "from the outside in, and the content before its name");
    // The next process cannot know which names the last one had synced when it died.
    synced.length = 0;
    const store = new BlobStore(dir, runtime);
    store.put("text", { class: "public" });
    assert.deepEqual(synced, names.toSpliced(3, 1));
    synced.length = 0;
    store.put("text", { class: "public" });
    assert.deepEqual(synced, names.slice(4), "once is enough for the folders");
  });

  test("a blob whose name could not be synced does not count as stored", () => {
    const dir = tempDir();
    let failAt = Infinity;
    let calls = 0;
    const store = new BlobStore(dir, { ...systemRuntime, sync: () => { if (++calls === failAt) throw new Error("EIO"); } });
    const path = store.path(store.put("a", { class: "public" }).sha256);
    rmSync(path);
    failAt = calls + 2; // the content, then the name
    assert.throws(() => store.put("a", { class: "public" }), /EIO/);
    assert.ok(!existsSync(path), "another sync of the folder would succeed without the name");
    store.put("a", { class: "public" });
    failAt = calls + 1;
    assert.throws(() => store.put("a", { class: "public" }), /EIO/);
    assert.ok(existsSync(path), "an event may name a blob that was there before");
  });

  test("a directory in place of a blob is not mistaken for one", () => {
    const store = new BlobStore(tempDir());
    const path = store.path(sha256("x"));
    mkdirSync(path, { recursive: true });
    assert.ok(!store.has(sha256("x")));
    assert.throws(() => store.get({ sha256: sha256("x"), class: "public" }));
    rmSync(dirname(path), { recursive: true });
  });

  test("rejects anything that is not a hash, so a reference cannot name a path", () => {
    const store = new BlobStore(tempDir());
    for (const bad of ["sha256:../../etc/passwd", "sha256:", `md5:${"0".repeat(64)}`, `sha256:${"A".repeat(64)}`]) assert.throws(() => store.get({ sha256: bad as never, class: "public" }), BlobError);
  });

  test("source text without a source is refused", () => {
    const store = new BlobStore(tempDir());
    assert.throws(() => store.put("text", { class: "source_text", sources: [] }));
  });

  test("putJson stores the canonical form and getJson reads it back", () => {
    const store = new BlobStore(tempDir());
    const ref = store.putJson({ b: 1, a: [null] }, { class: "public" });
    assert.equal(ref.sha256, sha256('{"a":[null],"b":1}'));
    assert.deepEqual(store.getJson(ref), { a: [null], b: 1 });
  });

  test("property: any bytes survive the round trip", () => {
    const store = new BlobStore(tempDir());
    forAll(25, (random) => {
      const bytes = random.bytes(random.int(0, 2000));
      const ref = store.put(bytes, { class: random.pick(["work", "public"] as const) });
      assert.deepEqual(store.get(ref), bytes);
      assert.equal(ref.sha256 === sha256(bytes), ref.class === "public");
    });
  });
});

describe("blobs of the classes chat, work and model_traffic", () => {
  const PRIVATE: BlobLabel[] = [{ class: "chat" }, { class: "work" }, { class: "model_traffic", sources: [] }];

  test("equal messages give different hashes, and none of them is the hash of the message", () => {
    for (const label of PRIVATE) {
      const store = new BlobStore(tempDir());
      const refs = Array.from({ length: 20 }, () => store.put("yes, delete it", label));
      assert.equal(new Set(refs.map((ref) => ref.sha256)).size, 20, label.class);
      assert.ok(refs.every((ref) => ref.sha256 !== sha256("yes, delete it")));
      assert.ok(refs.every((ref) => store.getText(ref) === "yes, delete it"));
      assert.deepEqual(store.getJson(store.putJson({ b: 1, a: "é" }, label)), { a: "é", b: 1 });
    }
  });

  test("are stored as 16 random bytes and the content, hashed together", () => {
    const store = new BlobStore(tempDir());
    const [one, two] = [store.put("ls", { class: "work" }), store.put("ls", { class: "work" })].map((ref) => ({ ref, file: readFileSync(store.path(ref.sha256)) }));
    for (const { ref, file } of [one!, two!]) {
      assert.equal(ref.sha256, sha256(file), "a third party checks the file as it is");
      assert.equal(file.length, 18);
      assert.equal(file.subarray(16).toString(), "ls");
    }
    assert.notDeepEqual(one!.file.subarray(0, 16), two!.file.subarray(0, 16));
  });

  test("a changed salt or content, or a file shorter than a salt, is an error", () => {
    const store = new BlobStore(tempDir());
    for (const at of [0, 15, 16]) {
      const ref = store.put("ls", { class: "work" });
      const file = readFileSync(store.path(ref.sha256));
      file[at]! ^= 1;
      writeFileSync(store.path(ref.sha256), file);
      assert.throws(() => store.get(ref), (error: unknown) => error instanceof BlobError && error.code === "corrupt");
    }
    const short = store.put("ls", { class: "public" });
    assert.throws(() => store.get({ ...short, class: "chat" }), (error: unknown) => error instanceof BlobError && error.code === "corrupt");
  });
});
