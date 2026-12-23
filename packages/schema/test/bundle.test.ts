// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { BUNDLE_FORMATS, BundleHead, DERIVED_FILES, EVENT_TYPES, ExcludedBlob, FINDINGS, Finding, GUARANTEES, GUARANTEES_VERSION, VERIFY_STEPS, VerifyRefusal, VerifyReport, check } from "../src/index.ts";
import { hash, ulid } from "./samples.ts";

const document = { document: { slug: "review", id: "0".repeat(32), hash: hash("a"), build: ulid(1), branch: ulid(2) }, sandbox: "active", included: { chat: false, modelTraffic: false, work: false } };
const common = { head: { seq: 9, hash: hash("b") }, algorithms: ["label@1"], report: "report@1", guarantees: { id: GUARANTEES_VERSION, entries: GUARANTEES, sha256: hash("c") } };
const draft = { ...common, format: BUNDLE_FORMATS.draft, profile: "draft", ...document };
const release = { id: ulid(3), signed: hash("d") };

test("head.json of a draft has no place for a release, and that of a release does not do without one", () => {
  assert.ok(check(BundleHead, draft).ok);
  assert.ok(!check(BundleHead, { ...draft, release }).ok);
  assert.ok(check(BundleHead, { ...draft, profile: "release", release }).ok);
  assert.ok(!check(BundleHead, { ...draft, profile: "release" }).ok);
  assert.ok(check(BundleHead, { ...common, format: BUNDLE_FORMATS["check-bib"], profile: "check-bib", bibliography: { id: ulid(1), file: hash("e"), format: "bib" } }).ok);
  assert.ok(!check(BundleHead, { ...common, format: BUNDLE_FORMATS["check-bib"], profile: "check-bib", ...document }).ok);
});

test("every event type belongs to one derived file at most", () => {
  const listed = Object.values(DERIVED_FILES).flat();
  assert.equal(new Set(listed).size, listed.length);
  for (const type of listed) assert.ok(EVENT_TYPES.includes(type), type);
});

test("a finding has a code of its own step only", () => {
  assert.deepEqual(Object.keys(FINDINGS), [...VERIFY_STEPS]);
  assert.ok(check(Finding, { step: "chain", code: "wrong_hash", effect: "breaks", seq: 4 }).ok);
  assert.ok(!check(Finding, { step: "blobs", code: "wrong_hash", effect: "breaks" }).ok);
  assert.ok(!check(Finding, { step: "chain", code: "wrong_hash", effect: "ignored" }).ok);
});

test("an answer without a verdict cannot be read as one", () => {
  const verifier = { name: "keraia-kernel", version: "0.1.0" };
  const report = { format: "keraia/verify@1", verifier, exit: 0, steps: [{ step: "chain", outcome: "passed" }], findings: [], omitted: [], hidden: [], assurance: [], limits: ["NC-OPERATOR"] };
  const refusal = { format: "keraia/verify@1", verifier, exit: 3, error: { code: "unsupported_version", detail: "bundle@1.7" } };
  assert.ok(check(VerifyReport, report).ok);
  assert.ok(!check(VerifyReport, { ...report, exit: 3 }).ok);
  assert.ok(check(VerifyRefusal, refusal).ok);
  assert.ok(!check(VerifyReport, refusal).ok);
  assert.ok(!check(VerifyRefusal, { ...refusal, exit: 0 }).ok);
});

test("an excluded blob says of which class it is, and source text also whose", () => {
  assert.ok(check(ExcludedBlob, { blob: { sha256: hash("a"), class: "chat" }, reason: "not_selected" }).ok);
  assert.ok(check(ExcludedBlob, { blob: { sha256: hash("a"), class: "source_text", sources: ["doi:10.1234/x"] }, reason: "not_redistributable" }).ok);
  assert.ok(!check(ExcludedBlob, { blob: { sha256: hash("a"), class: "source_text" }, reason: "not_redistributable" }).ok);
  assert.ok(!check(ExcludedBlob, { blob: { sha256: hash("a"), class: "chat" }, reason: "lost" }).ok);
});

test("the words of guarantees@1 never change", () => {
  // The keys of an entry are in the order of JCS already, and its strings need no other escapes than JSON.stringify writes.
  assert.equal(createHash("sha256").update(JSON.stringify(GUARANTEES)).digest("hex"), "e1ca433e5d19ad7020f9aeb22a89e7fef47a403ca1440969cf3c17b335a778c2");
  assert.deepEqual(GUARANTEES.map(({ id }) => id), ["G1", "G2", "G3", "G4", "G5", "G6", "NC-TRUTH", "NC-PARAPHRASE", "NC-COMPLETE", "NC-OPERATOR", "NC-WEB", "NC-WORKSPACE"]);
  for (const { id, kind } of GUARANTEES) assert.equal(kind, id.startsWith("G") ? "claim" : "non_claim");
});
