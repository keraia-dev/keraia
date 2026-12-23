// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { crc32 } from "node:zlib";
import type { BlobClass, Sha256 } from "@keraia/schema";
import { archiveSize, centralHeader, endRecord, localHeader } from "../../src/bundle/archive.ts";
import { bagFile, tagFiles } from "../../src/bundle/bag.ts";
import { blobPath } from "../../src/bundle/files.ts";
import { BlobStore, sha256 } from "../../../kernel/src/core/index.ts";
import { fakeRuntime, tempDir } from "../../../kernel/test/support/env.ts";
import { assemble } from "../verify/support/forge.ts";

const vector = <T>(name: string): T => JSON.parse(readFileSync(join(import.meta.dirname, "../../../../conformance/vectors", name), "utf8")) as T;

describe("the published vectors", () => {
  const { payload, info, tagFiles: tags, digest, folder, archive } = vector<{
    payload: Record<string, string>; info: { software: string; date: string; identifier: Sha256 }; tagFiles: Record<string, string>; digest: Sha256; folder: string; archive: { sha256: Sha256; bytes: number; base64: string };
  }>("container.json");

  test("the tag files are those of the format, whatever the order of the payload", () => {
    const files = Object.entries(payload).map(([path, content]) => bagFile(`data/${path}`, content));
    for (const order of [files, files.toReversed()]) {
      const made = tagFiles({ version: info.software.split("/")[1]!, date: info.date, identifier: info.identifier }, order);
      assert.deepEqual(Object.fromEntries(made), tags);
      assert.equal(sha256(made.get("tagmanifest-sha256.txt")!), digest);
    }
  });

  test("the archive is that of the format, byte for byte, and its size is known before", () => {
    const contents = [...Object.entries(tags), ...Object.entries(payload).map(([path, content]) => [`data/${path}`, content] as const)].map(([path, content]) => ({ name: `${folder}/${path}`, content: Buffer.from(content) })).sort((a, b) => (a.name < b.name ? -1 : 1));
    const [parts, central]: Buffer[][] = [[], []];
    let offset = 0;
    for (const { name, content } of contents) {
      const entry = { name, bytes: content.length, crc: crc32(content) };
      central!.push(centralHeader(entry, offset));
      const header = localHeader(entry);
      parts!.push(header, content);
      offset += header.length + content.length;
    }
    const made = Buffer.concat([...parts!, ...central!, endRecord(contents.length, central!.reduce((sum, { length }) => sum + length, 0), offset)]);
    assert.equal(made.toString("base64"), archive.base64);
    assert.deepEqual([made.length, sha256(made)], [archive.bytes, archive.sha256]);
    assert.equal(archiveSize(contents.map(({ name, content }) => ({ name, bytes: content.length }))), archive.bytes);
    // The tool with which the tests forge archives has to agree, or they would prove something else.
    assert.deepEqual(Buffer.from(assemble(contents)), made);
  });

  test("a blob is stored under its hash, and private ones have salt in front of their content", () => {
    const { blobs } = vector<{ blobs: { class: BlobClass; content: string; stored: string; sha256: Sha256; path: string }[] }>("blobs.json");
    const folder = tempDir();
    const store = new BlobStore(folder, fakeRuntime());
    for (const blob of blobs) {
      const stored = Buffer.from(blob.stored, "hex");
      assert.equal(sha256(stored), blob.sha256);
      assert.equal(blobPath(blob.sha256), blob.path);
      store.put("", { class: "public" });
      const path = store.path(blob.sha256);
      try { writeFileSync(path, stored, { flag: "wx" }); } catch { store.put(stored, { class: "public" }); }
      assert.equal(Buffer.from(store.get({ sha256: blob.sha256, class: blob.class })).toString(), blob.content, blob.class);
    }
  });
});
