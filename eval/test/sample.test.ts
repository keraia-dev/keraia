// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { FILES, type Item, checkHash, readBadalova, readHallmark, sha256 } from "../src/data.ts";
import { developmentSet, mentions, readCode, sameWork, signatureOf } from "../src/overlap.ts";
import { CHUNKS, GENUINE_OF_HALLMARK, PER_KIND_OF_HALLMARK, drawSample, fromJsonl, toJsonl } from "../src/sample.ts";

const EVAL = join(import.meta.dirname, "..");
const PACKAGES = join(EVAL, "../packages");
const text = readFileSync(join(EVAL, "data/sample.jsonl"), "utf8");
const sample = fromJsonl(text);

describe("the sample", () => {
  test("is the one that the protocol names", () => {
    assert.match(readFileSync(join(EVAL, "PROTOCOL.md"), "utf8"), new RegExp(`sample\\.jsonl\` has SHA-256 \`${sha256(text)}\``));
    assert.equal(toJsonl(sample), text);
    for (const { bib, sha256: hash } of sample) assert.equal(sha256(bib), hash);
    assert.equal(new Set(sample.map(({ id }) => id)).size, sample.length);
    assert.deepEqual([...new Set(sample.map(({ chunk }) => chunk))], Array.from({ length: CHUNKS }, (_, i) => i + 1));
  });

  test("has no work of the development set of check-bib", () => {
    const development = developmentSet(join(PACKAGES, "sources/test/corpus"));
    assert.ok(development.length >= 246);
    for (const { id, bib } of sample) {
      const signature = signatureOf(bib);
      for (const known of development) assert.ok(known.id !== id && !sameWork(signature, known.signature), `${id} is ${known.id}`);
    }
  });

  test("occurs in no other test and no code of check-bib", () => {
    const code = readCode(PACKAGES);
    assert.ok(mentions(code, "@misc{a,\n  title = {Attention Is All {You} Need},\n}\n"), "the search must find what is there");
    assert.ok(mentions(code, "@misc{a,\n  title = {Other},\n  doi = {10.1016/S0140-6736(97)11096-0},\n}\n"));
    assert.deepEqual(sample.filter(({ bib }) => mentions(code, bib)).map(({ id }) => id), []);
  });

  test("tells a tool nothing about the labels", () => {
    for (const { id, bib } of sample) {
      assert.doesNotMatch(bib, /manual_label|hallucinat(?:ed|ion)_type|VALID|HALLUCINATED|problematic|^\s*%|^\s*url = .*hallmark/m, id);
      if (/^[0-9a-f]{12}$/.test(id)) assert.doesNotMatch(bib, /^\s*(?:url|note) = /m, id);
    }
  });
});

describe("drawing", () => {
  const entry = (id: string, kind: string, title = `Work number ${id} on ${sha256(id).slice(0, 8)}`): Item => ({ id, set: "hallmark", truth: kind === "genuine" ? "genuine" : "wrong", kind, bib: `@article{${id},\n  title = {${title}},\n  author = {Ada Test},\n  year = {2020},\n}\n` });
  const pool = [...Array.from({ length: 90 }, (_, i) => entry(`g${i}`, "genuine")), ...["x", "y"].flatMap((kind) => Array.from({ length: 9 }, (_, i) => entry(`${kind}${i}`, kind)))];

  test("depends on the hashes alone, not on the order of the files", () => {
    const [one, other] = [drawSample([], pool, []), drawSample([], [...pool].reverse(), [])];
    assert.equal(toJsonl(one.sample), toJsonl(other.sample));
    assert.equal(one.sample.filter(({ kind }) => kind === "genuine").length, GENUINE_OF_HALLMARK);
    for (const kind of ["x", "y"]) assert.equal(one.sample.filter((item) => item.kind === kind).length, PER_KIND_OF_HALLMARK);
  });

  test("leaves out known works, repeated works and broken entries, and says why", () => {
    const taken = drawSample([], pool, []).sample[0]!;
    const known = { id: "elsewhere", signature: signatureOf(taken.bib) };
    const { sample: without, left } = drawSample([], pool, [known]);
    assert.ok(!without.some(({ id }) => id === taken.id));
    assert.deepEqual(left, [{ id: taken.id, set: "hallmark", because: "development set: elsewhere (title)" }]);

    const twice = pool.map((item) => (item.kind === "genuine" ? item : entry(item.id, item.kind, "The same work under many keys")));
    assert.throws(() => drawSample([], twice, []), /entries are missing/);
    const broken = pool.map((item) => (item.id === taken.id ? { ...item, bib: item.bib.replace("title = {", "title = {{") } : item));
    assert.match(drawSample([], broken, []).left[0]!.because, /braces/);
  });
});

describe("reading the published files", () => {
  test("a file with another hash is refused", () => {
    assert.throws(() => checkHash("hallmark", new TextEncoder().encode("{}")), /expected 40bbd388/);
    for (const { sha256: hash } of Object.values(FILES)) assert.match(readFileSync(join(EVAL, "PROTOCOL.md"), "utf8"), new RegExp(hash));
  });

  test("labels come from the table, not from the comments of the transcription", () => {
    const csv = '\uFEFFdocument_id,reference_number,reference,manual_label\r\nP1,R1,"A, ""B"", C",problematic\r\nP1,R2,D,verified\r\n';
    const bib = "% credit\n\n% P1 R1 (manual_label: verified)\n@misc{p1r1,\n  title = {B},\n}\n\n% P1 R2 (manual_label: verified)\n@misc{p1r2,\n  title = {D},\n}\n";
    assert.deepEqual(readBadalova(csv, bib), [
      { id: "p1r1", set: "badalova-mayr", truth: "wrong", kind: "problematic", bib: "@misc{p1r1,\n  title = {B},\n}\n" }, { id: "p1r2", set: "badalova-mayr", truth: "genuine", kind: "genuine", bib: "@misc{p1r2,\n  title = {D},\n}\n" },
    ]);
    assert.throws(() => readBadalova(csv.replace("verified", "maybe"), bib), /unknown label/);
    assert.throws(() => readBadalova(csv, bib.replace("p1r2", "p1r3")), /not transcribed/);
  });

  test("the field of HALLMARK that gives the answer away is dropped", () => {
    const line = JSON.stringify({ bibtex_key: "ab", bibtex_type: "article", fields: { title: "T", url: "https://example.org" }, label: "VALID", hallucination_type: null });
    assert.deepEqual(readHallmark(`${line}\n`), [{ id: "ab", set: "hallmark", truth: "genuine", kind: "genuine", bib: "@article{ab,\n  title = {T},\n}\n" }]);
  });
});
