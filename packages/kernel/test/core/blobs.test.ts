// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { BlobRef, check } from "@keraia/schema";
import { BlobError, BlobStore, sha256 } from "../../src/core/index.ts";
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
    assert.deepEqual(store.get(ref.sha256), bytes);
    assert.ok(store.has(ref.sha256));
    assert.ok(!store.has(sha256("other")));
  });

  test("leaves no temporary files behind and does not rewrite an existing blob", () => {
    const dir = tempDir();
    const store = new BlobStore(dir);
    const ref = store.put("same", { class: "public" });
    const path = store.path(ref.sha256);
    const before = statSync(path).ino;
    store.put("same", { class: "chat" });
    assert.equal(statSync(path).ino, before);
    const names = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => statSync(join(dir, name)).isFile());
    assert.equal(names.length, 1);
  });

  test("a damaged or missing blob is an error on read, never data", () => {
    const store = new BlobStore(tempDir());
    const ref = store.put("original", { class: "public" });
    writeFileSync(store.path(ref.sha256), "0riginal");
    assert.throws(() => store.get(ref.sha256), (error: unknown) => error instanceof BlobError && error.code === "corrupt");
    assert.throws(() => store.get(sha256("never stored")), (error: unknown) => error instanceof BlobError && error.code === "missing");
  });

  test("storing the right bytes again heals a damaged blob", () => {
    const store = new BlobStore(tempDir());
    const ref = store.put("original", { class: "public" });
    writeFileSync(store.path(ref.sha256), "0riginal");
    store.put("original", { class: "public" });
    assert.equal(new TextDecoder().decode(store.get(ref.sha256)), "original");
  });

  test("a directory in place of a blob is not mistaken for one", () => {
    const store = new BlobStore(tempDir());
    const path = store.path(sha256("x"));
    mkdirSync(path, { recursive: true });
    assert.ok(!store.has(sha256("x")));
    assert.throws(() => store.get(sha256("x")));
    rmSync(dirname(path), { recursive: true });
  });

  test("rejects anything that is not a hash, so a reference cannot name a path", () => {
    const store = new BlobStore(tempDir());
    for (const bad of ["sha256:../../etc/passwd", "sha256:", `md5:${"0".repeat(64)}`, `sha256:${"A".repeat(64)}`]) assert.throws(() => store.get(bad as never), BlobError);
  });

  test("source text without a source is refused", () => {
    const store = new BlobStore(tempDir());
    assert.throws(() => store.put("text", { class: "source_text", sources: [] }));
  });

  test("putJson stores the canonical form and getJson reads it back", () => {
    const store = new BlobStore(tempDir());
    const ref = store.putJson({ b: 1, a: [null] }, { class: "public" });
    assert.equal(ref.sha256, sha256('{"a":[null],"b":1}'));
    assert.deepEqual(store.getJson(ref.sha256), { a: [null], b: 1 });
  });

  test("property: any bytes survive the round trip", () => {
    const store = new BlobStore(tempDir());
    forAll(25, (random) => {
      const bytes = random.bytes(random.int(0, 2000));
      const ref = store.put(bytes, { class: "work" });
      assert.deepEqual(store.get(ref.sha256), bytes);
      assert.equal(ref.sha256, sha256(bytes));
    });
  });
});
